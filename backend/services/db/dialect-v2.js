'use strict';

/**
 * dialect v2 — همان قرارداد `dialect-v1` روی اسکیمای v2.
 *
 * هیچ SQL خامی از سرویس این‌جا اجرا نمی‌شود؛ هر عملیات متد صریح خودش را دارد.
 * ستون‌های `flags/cats/metrics/services/...` که API انتظار دارد این‌جا بازسازی می‌شوند
 * (`hydrate`)، پس سرویس‌های presentation و گزارش HTML دست نخورده می‌مانند.
 */

const { flagMasks } = require('./indicator-registry');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { tableNameOf } = require('./schema-v2-builder');
const {
  fromV2Row, toDateIso, toJalaliDay, stampEpochMs, stampDigitsFromEpoch, columnMapsOf,
} = require('./row-mapper-v2');

/** ترتیب کلیدهای jsonb در پستگرس: ابتدا طول، سپس مقایسهٔ بایتی */
function jsonbKeyOrder(a, b) {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return ab.length - bb.length;
  return Buffer.compare(ab, bb);
}

function databaseSearchClause(search, masks, add, searchField) {
  const queryParam = add(search);
  if (searchField === 'requestId') return `strpos(lower(s.request_id::text), lower(${queryParam})) > 0`;
  const safeText = (value) => `'${String(value).replace(/'/g, "''")}'`;
  const flagText = Object.entries(masks).map(([id, mask]) =>
    `CASE WHEN (s.flags & ${mask.toString()}) <> 0 THEN ${safeText(`${id} true بله`)} ELSE ${safeText(`${id} false خیر`)} END`,
  );
  const valueText = `COALESCE((
    SELECT string_agg(v.value, ' ')
      FROM value_dict v
     WHERE v.bank = $3::text AND (
       (v.kind = 'model' AND v.code = s.model_code) OR
       (v.kind = 'status' AND v.code = s.status_code) OR
       (v.kind = 'error' AND v.code = s.error_code) OR
       (v.kind = 'message' AND v.code = s.message_code) OR
       (v.kind = 'amountKind' AND v.code = s.amount_kind)
     )
  ), '')`;
  const categoryText = `COALESCE((
    SELECT string_agg(cd.value, ' ')
      FROM unnest(s.cat_codes) WITH ORDINALITY AS c(value_code, cat_code)
      JOIN cat_dict cd ON cd.bank = $3::text
       AND cd.cat_code = c.cat_code AND cd.value_code = c.value_code
  ), '')`;
  const flags = flagText.length ? `concat_ws(' ', ${flagText.join(', ')})` : "''";
  const conditions = [`strpos(lower(concat_ws(' ', to_jsonb(s)::text, to_jsonb(d)::text, ${valueText}, ${categoryText}, ${flags}, CASE WHEN s.is_success THEN 'موفق success true' ELSE 'ناموفق fail false' END)), lower(${queryParam})) > 0`];
  const digits = String(search).replace(/\D/g, '');
  if (/^1[34]\d{6}$/.test(digits)) {
    const isoDay = toDateIso(digits);
    if (isoDay) conditions.push(`s.day = ${add(isoDay)}::date`);
  } else if (/^1[34]\d{10}$/.test(digits)) {
    const minuteStart = stampEpochMs(digits);
    if (minuteStart !== null) {
      conditions.push(`(s.ts >= ${add(minuteStart)}::bigint AND s.ts < ${add(minuteStart + 60000)}::bigint)`);
    }
  }
  return `(${conditions.join(' OR ')})`;
}

const BANK_OF_TABLE = {
  samples_mellat: 'tavan_mellat',
  samples_resalat: 'tavan_resalat',
  samples_postbank: 'tavan_postbank',
};

class V2Dialect {
  /**
   * @param {{query: Function}} db
   * @param {{registry: Record<string, object>, listSpecs?: Record<string, string[]>}} options
   */
  constructor(db, { registry, listSpecs = {} }) {
    this.db = db;
    this.registry = registry;
    this.listSpecs = listSpecs;
    this.valueDict = new (require('./value-dict').ValueDict)(db);
    this.catDict = require('./schema-v2-builder').createCatDict(db);
    this.loaded = false;
    /** شمارندهٔ کدهای بدون برچسب در آخرین نگاشت (برای بازخوانی دیکشنری) */
    this.catMisses = 0;
    /** سقف پرش صفحه (OFFSET) — بالاتر از این، فقط صفحه‌بندی cursor مجاز است */
    this.maxOffset = Number(process.env.CE_LIST_MAX_OFFSET || 100000);
  }

  get name() {
    return 'v2';
  }

  async ready() {
    if (this.loaded) return;
    await this.valueDict.load();
    await this.catDict.load();
    this.loaded = true;
  }

  invalidate() {
    this.valueDict.invalidate();
    this.loaded = false;
  }

  /** جدول نمونهٔ یک بانک (برای مسیرهای تجمیع) */
  tableOf(bankKey) {
    const found = Object.entries(BANK_OF_TABLE).find(([, key]) => key === bankKey);
    if (!found) throw new Error(`V2Dialect: بانک ناشناخته ${bankKey}`);
    return found[0];
  }

  bankOf(table) {
    const bankKey = BANK_OF_TABLE[table];
    if (!bankKey) throw new Error(`V2Dialect: جدول ناشناخته ${table}`);
    return bankKey;
  }

  isoRange(from, to) {
    const asIso = (value) => {
      const text = String(value ?? '');
      // روز شمسی ۱۳xx/۱۴xx → میلادی؛ تاریخ میلادی همان‌طور می‌ماند
      return /^1[34]\d{2}-\d{2}-\d{2}$/.test(text) ? toDateIso(text) : text;
    };
    return [asIso(from), asIso(to)];
  }

  /** ستون‌های کامل (شامل جزئیات jsonb) — برای buildDashboard/گزارش */
  /**
   * دیکشنری‌ها (cat_dict/value_dict) در حافظه کش می‌شوند — ولی ingestion می‌تواند
   * مقدار تازه اضافه کند. اگر کدی در ردیف‌ها بدون معنی بماند، یک‌بار دیکشنری‌ها را
   * بازخوانی می‌کنیم و نگاشت را تکرار می‌کنیم (بدون restart، بدون گم‌شدن مقدار).
   */
  async refreshDicts() {
    this.valueDict = new (require('./value-dict').ValueDict)(this.db);
    this.catDict = require('./schema-v2-builder').createCatDict(this.db);
    await this.valueDict.load();
    await this.catDict.load();
    this.dictsLoadedAt = Date.now();
  }

  selection(bankKey, alias = 's') {
    return `${alias}.*, d.flag_extra, d.cat_extra, d.list_extra, d.rank_extra, d.credit_extra, d.credit_value, d.summary_extra, ${alias}.day AS day_iso`;
  }

  /**
   * ستون‌های سبک برای `/api/list` — فهرست عمومی به `sample_detail` نیازی ندارد.
   * علت: خواندن jsonb جزئیات ۱۰۰ ردیف ≈ ۶۸ کیلوبایت JSON بود که همان ۳۰ میلی‌ثانیهٔ
   * اختلاف با v1 را می‌ساخت.
   */
  listSelection(alias = 's') {
    return `${alias}.request_id, ${alias}.unique_key, ${alias}.day AS day_iso,
      ${alias}.ts, ${alias}.is_success, ${alias}.model_code, ${alias}.status_code, ${alias}.error_code,
      ${alias}.message_code, ${alias}.total_time_s, ${alias}.pd, ${alias}.suggested_amount,
      ${alias}.amount_kind, ${alias}.score_req, ${alias}.flags, ${alias}.cat_codes,
      ${alias}.has_overdue, ${alias}.cheque_count, ${alias}.cheque_amount,
      ${alias}.overdue_count, ${alias}.overdue_amount, ${alias}.has_cheque,
      ${alias}.total_time_s AS rank_value,
      d.credit_value`;
  }

  joinDetail(table, bankKey) {
    return `FROM ${table} s
      LEFT JOIN sample_detail d
        ON d.bank = '${bankKey}' AND d.day = s.day AND d.request_id = s.request_id`;
  }

  /** ردیف v2 → شکل v1 (همان چیزی که consumeRow/UI می‌خواهد) */
  hydrate(bankKey, row, stats) {
    return fromV2Row({
      sample: row,
      detail: {
        flag_extra: row.flag_extra,
        cat_extra: row.cat_extra,
        list_extra: row.list_extra,
        rank_extra: row.rank_extra,
        credit_extra: row.credit_extra,
        credit_value: row.credit_value,
        summary_extra: row.summary_extra,
      },
      stats,
      valueDict: this.valueDict,
      catDict: this.catDict,
      bankKey,
      registry: {
        ...this.registry[bankKey],
        ...columnMapsOf(this.registry[bankKey]),
        listSpecs: this.listSpecs[bankKey] || [],
      },
    });
  }

  async countRange(table, from, to) {
    const [fromIso, toIso] = this.isoRange(from, to);
    const result = await this.db.query(
      `SELECT COUNT(*)::int AS total FROM ${table} WHERE day BETWEEN $1::date AND $2::date`,
      [fromIso, toIso],
    );
    return { rows: result.rows };
  }

  async days(table, from, to) {
    const [fromIso, toIso] = this.isoRange(from, to);
    const result = await this.db.query(
      `SELECT DISTINCT day FROM ${table} WHERE day BETWEEN $1::date AND $2::date ORDER BY day`,
      [fromIso, toIso],
    );
    return { rows: result.rows.map((row) => ({ day: toJalaliDay(row.day) })) };
  }

  /**
   * کشف «سرویس‌های موجود» — در v1 از `display_extras.serviceKeys` هر ردیف می‌آمد،
   * در v2 از رجیستری (که همان فهرست است). خروجی دقیقاً هم‌شکل v1 تا سرویس دست نخورد.
   */
  async serviceDiscovery(table, from, to) {
    const bankKey = this.bankOf(table);
    return {
      rows: [{
        display_extras: { serviceKeys: [...this.registry[bankKey].service] },
        services: Object.fromEntries(this.registry[bankKey].service.map((id) => [id, 'ok'])),
      }],
      rowCount: 1,
    };
  }

  /**
   * صفحهٔ cursor برای `buildDashboard`.
   * cursor در v1 سه‌تایی `(day, stamp_key, request_id)` است؛ در v2 `(day, ts, request_id)`.
   */
  /**
   * صفحهٔ cursor برای `buildDashboard` — کلید `(day, ts, request_id)` که **دقیقاً**
   * همان ایندکس `idx_*_day_ts` است. با این ترتیب هیچ Sort node لازم نیست
   * (B4: قبلاً `COALESCE(...)` ترتیب را از ایندکس جدا می‌کرد و هر صفحه sort کامل می‌شد).
   */
  /** نسخهٔ این dialect با اتصال سریال‌شده (برای `buildDashboard` مسیر قدیمی) */
  onSerial(db) {
    const clone = Object.create(Object.getPrototypeOf(this));
    Object.assign(clone, this);
    clone.db = db;
    return clone;
  }

  async cursorPage(table, from, to, cursor, limit, retried = false) {
    const bankKey = this.bankOf(table);
    this.catMisses = 0;
    const [fromIso, toIso] = this.isoRange(from, to);
    const [cursorDay, cursorStamp, cursorId] = cursor;
    // مهلک: `hydrate()` روز را **شمسی** برمی‌گرداند و سرویس همان را به‌عنوان cursor پس می‌دهد.
    // اگر همان مقدار شمسی به ستون `date` داده شود، مقایسه با سال ۱۴۰۵ میلادی انجام می‌شود و
    // صفحه‌بندی هرگز جلو نمی‌رود (با <۱۰۰۰ ردیف دیده نمی‌شد چون فقط یک صفحه بود).
    const cursorIsoDay = /^1[34]\d{2}-/.test(String(cursorDay ?? ''))
      ? toDateIso(String(cursorDay))
      : String(cursorDay ?? '');
    const ts = cursorStamp ? stampEpochMs(cursorStamp) : null;
    const hasCursor = Boolean(cursorIsoDay) && ts !== null && UUID_RE.test(String(cursorId ?? ''));
    const whereCursor = hasCursor
      ? 'AND (s.day, s.ts, s.request_id) > ($3::date, $4::bigint, $5::uuid)'
      : '';
    const params = hasCursor
      ? [fromIso, toIso, cursorIsoDay, String(ts), String(cursorId), Number(limit)]
      : [fromIso, toIso, Number(limit)];
    const result = await this.db.query(
      `SELECT ${this.selection(bankKey)}
         ${this.joinDetail(table, bankKey)}
        WHERE s.day BETWEEN $1::date AND $2::date ${whereCursor}
        ORDER BY s.day, s.ts, s.request_id
        LIMIT $${hasCursor ? 6 : 3}::int`,
      params,
    );
    const stats = {};
    const rows = result.rows.map((row) => this.hydrate(bankKey, row, stats));
    this.catMisses = stats.miss || 0;
    if (this.catMisses && !retried) {
      // دیکشنری بعد از بالا آمدن سرویس عوض شده (ingest تازه) → یک‌بار بازخوانی و تکرار
      await this.refreshDicts();
      return this.cursorPage(table, from, to, cursor, limit, true);
    }
    return { rows, rowCount: rows.length };
  }

  /**
   * `/api/list` روی v2.
   * ورودی همان `{type, id, value, status}` است که v1 از پارامترها می‌ساخت.
   */
  async list({ table, params = {}, type, id, value, status, limit, offset, from, to, cursor, search, searchField }) {
    const bankKey = this.bankOf(table);
    search = String(search ?? params.search ?? '').trim().slice(0, 200);
    searchField = searchField ?? params.searchField;
    // همان قواعد تفسیر `type/id/value` که `dialect-v1.buildList` دارد
    if (!type) {
      const raw = params.indicator || '';
      type = params.type || 'flag';
      id = params.id || '';
      if (!params.type && raw.includes(':')) {
        const [prefix, ...rest] = raw.split(':');
        if (['flag', 'metric', 'cat', 'service'].includes(prefix)) {
          type = prefix;
          id = rest.join(':');
        }
      } else if (!params.type && raw) {
        id = raw;
      }
      if (!id && raw === 'slow') { type = 'slow'; id = 'slow'; }
      if (!id && raw === 'creditAlert') { type = 'creditAlert'; id = 'creditAlert'; }
    }
    value = value ?? params.value;
    status = status ?? params.status;
    const registry = this.registry[bankKey];
    const masks = flagMasks(registry);
    const { metricColumnMap } = columnMapsOf(registry);
    const [fromIso, toIso] = this.isoRange(from, to);

    const where = ['s.day BETWEEN $1::date AND $2::date'];
    // $3 = بانک (برای join با sample_detail در همین دستور)
    const values = [fromIso, toIso, bankKey];
    const add = (v) => {
      values.push(v);
      return `$${values.length}`;
    };

    // B4: `request_id` همیشه UUID است ⇒ ترتیب می‌تواند مستقیماً روی ایندکس بنشیند
    const idText = 's.request_id';
    let order = 's.day, s.ts, s.request_id';
    if (type === 'flag' && id) {
      const mask = masks[id];
      if (!mask) throw new Error(`V2Dialect: پرچم ناشناخته ${id}`);
      where.push(`(s.flags & ${mask.toString()}) <> 0`);
    } else if (type === 'cat' && id) {
      const catCode = registry.cat.indexOf(id) + 1;
      if (!catCode) throw new Error(`V2Dialect: دستهٔ ناشناخته ${id}`);
      if (value !== undefined && value !== null && value !== '') {
        const code = this.catDict.codeOf(bankKey, catCode, value);
        where.push(`s.cat_codes[${catCode}] = ${add(code)}`);
      } else {
        where.push(`COALESCE(s.cat_codes[${catCode}], 0) > 0`);
      }
    } else if (type === 'metric' && id) {
      const column = metricColumnMap[id];
      if (!column) throw new Error(`V2Dialect: متریک ناشناخته ${id}`);
      where.push(`s.${column} IS NOT NULL`);
      order = `s.${column} DESC NULLS LAST, ${idText}`;
    } else if (type === 'service' && id) {
      const serviceIndex = registry.service.indexOf(id);
      if (serviceIndex < 0) throw new Error(`V2Dialect: سرویس ناشناخته ${id}`);
      const shift = (BigInt(serviceIndex) * 3n).toString();
      // «ok» = کد ۱؛ هر چیز دیگری (یا اصلاً ماسک صفر) یعنی نقص
      where.push(`((s.service_kinds >> ${shift}) & 7) NOT IN (0, 1)`);
    } else if (type === 'slow') {
      where.push('s.total_time_s > 4');
      order = `s.total_time_s DESC NULLS LAST, ${idText}`;
    } else if (type === 'creditAlert') {
      if (id === 'overdue') where.push('s.has_overdue');
      else if (id === 'cheque') where.push('s.has_cheque');
      else where.push('(s.has_overdue OR s.has_cheque)');
    } else if (type === 'all') {
      // بدون فیلتر
    } else if (id) {
      const mask = masks[id];
      if (!mask) throw new Error(`V2Dialect: پرچم ناشناخته ${id}`);
      where.push(`(s.flags & ${mask.toString()}) <> 0`);
    }
    if (status === 'success' || status === 'fail') {
      where.push(`s.is_success = ${add(status === 'success')}`);
    }
    if (search) where.push(databaseSearchClause(search, masks, add, searchField));

    /**
     * ۳-الف — صفحه‌بندی keyset.
     *
     *  * ترتیب پیش‌فرض `(day, ts, request_id)` — دقیقاً ایندکس `idx_*_day_ts`.
     *  * برای `metric`/`slow` کلید `(مقدار DESC، request_id)` است.
     *  * `offset` فقط برای «پرش به صفحهٔ N» و با سقف `CE_LIST_MAX_OFFSET`.
     *  * `total` از شمارش فیلترشده (ایندکس‌محور) می‌آید، نه `COUNT(*) OVER()` در هر صفحه.
     */
    const rankType = (type === 'metric' && id) || type === 'slow';
    const cursorState = this.decodeCursor(cursor, rankType);
    const safeOffset = Math.min(Math.max(Number(offset) || 0, 0), this.maxOffset);

    if (cursorState) {
      if (rankType) {
        const column = type === 'slow' ? 's.total_time_s' : metricColumnMap[id];
        where.push(`(${column}, s.request_id) < (${add(cursorState.value)}::double precision, ${add(cursorState.id)}::uuid)`);
      } else {
        where.push(`(s.day, s.ts, s.request_id) > (${add(cursorState.day)}::date, ${add(cursorState.ts)}::bigint, ${add(cursorState.id)}::uuid)`);
      }
    }

    const sql =
      `SELECT ${this.listSelection()}
         FROM ${table} s
         LEFT JOIN sample_detail d ON d.bank = $3::text AND d.day = s.day AND d.request_id = s.request_id
        WHERE ${where.join(' AND ')}
        ORDER BY ${order}
        LIMIT ${add(limit)}::int ${cursorState ? '' : `OFFSET ${add(safeOffset)}::int`}`;
    const result = await this.db.query(sql, values);
    const total = await this.countForFilter(bankKey, table, where, values, {
      type, id, value, status, search, searchField, fromIso, toIso, masks, metricColumnMap,
    });
    // نگاشت سبک: فهرست به jsonb‌های `sample_detail` نیازی ندارد (۶۸KB→۰ در ۱۰۰ ردیف)
    const masksForList = masks;
    const dict = this.valueDict;
    const catDict = this.catDict;
    const catIds = registry.cat;
    let catMisses = 0;
    const rows = result.rows.map((row) => {
      const stamp = row.ts ? stampDigitsFromEpoch(row.ts) : null;
      const onFlags = [];
      for (const [flagId, mask] of Object.entries(masksForList)) {
        if ((BigInt(row.flags ?? 0) & mask) !== 0n) onFlags.push(flagId);
      }
      // مثل v1: همهٔ پرچم‌ها با مقدار بولی (خاموش‌ها false) و به ترتیب کلید jsonb
      const flagEntries = Object.entries(masksForList)
        .map(([flagId, mask]) => [flagId, (BigInt(row.flags ?? 0) & mask) !== 0n])
        .sort((a, b) => jsonbKeyOrder(a[0], b[0]));
      const cats = {};
      const codes = row.cat_codes || [];
      for (let catIndex = 0; catIndex < codes.length; catIndex += 1) {
        const code = codes[catIndex];
        const catId = catIds[catIndex];
        if (!catId || !code) continue;
        const value = catDict.valueOf(bankKey, catIndex + 1, code);
        if (value !== undefined) cats[catId] = value;
        else { catMisses += 1; }
      }
      // اولویت با `credit_alert` ذخیره‌شدهٔ v1 (resalat) و در نبودِ آن همان ساخت مشتق‌شده
      const alerts = row.credit_value
        ? row.credit_value
        : row.has_overdue || row.has_cheque
        ? {
          overdue: row.has_overdue
            ? { bool: true, count: row.overdue_count, totalAmount: row.overdue_amount }
            : null,
          cheque: row.has_cheque
            ? { bool: true, count: row.cheque_count, totalAmount: row.cheque_amount }
            : null,
        }
        : null;
      return {
        request_id: row.request_id,
        unique_key: row.unique_key,
        day: toJalaliDay(row.day_iso),
        inserted_at: stamp,
        stamp_key: stamp,
        is_success: row.is_success,
        model_name: dict.valueOf(bankKey, 'model', row.model_code),
        status_code: dict.valueOf(bankKey, 'status', row.status_code),
        error_code: dict.valueOf(bankKey, 'error', row.error_code),
        message_key: dict.valueOf(bankKey, 'message', row.message_code),
        total_time_s: row.total_time_s,
        pd: row.pd,
        suggested_amount: row.suggested_amount === null || row.suggested_amount === undefined
          ? null
          : String(row.suggested_amount),
        amount_kind: dict.valueOf(bankKey, 'amountKind', row.amount_kind),
        score_req: row.score_req,
        flags: Object.fromEntries(flagEntries),
        cats,
        credit_alerts: alerts,
      };
    });
    // اگر کدی در دیکشنری نبود (ingestion بعد از بالا آمدن سرویس مقدار تازه افزوده)،
    // یک‌بار دیکشنری را بازخوانی و نگاشت را تکرار می‌کنیم تا هیچ برچسبی خالی نماند.
    if (catMisses && this.refreshDicts) {
      await this.refreshDicts();
      return this.list({ table, params, type, id, value, status, limit, offset, from, to, cursor, search, searchField });
    }
    const lastRow = result.rows[result.rows.length - 1];
    return {
      type,
      id,
      rows: rows.map((row) => ({
        ...row,
        sid: row.request_id,
        // ترتیب کلیدهای jsonb پستگرس = اول طول، بعد بایت‌به‌بایت
        true_flags: Object.entries(row.flags)
          .filter(([, v]) => v === true)
          .map(([k]) => k)
          .sort(jsonbKeyOrder),
      })),
      total,
      nextCursor: rows.length === Number(limit) ? this.nextCursorOf(lastRow, rankType) : null,
      offset: cursorState ? null : safeOffset,
    };
  }

  /** رمزگذاری/رمزگشایی cursor — رشتهٔ شفاف base64 برای کلاینت */
  encodeCursor(state) {
    if (!state) return null;
    return Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
  }

  decodeCursor(cursor, rankType) {
    if (!cursor || typeof cursor !== 'string') return null;
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (rankType) {
      if (!parsed || !UUID_RE.test(String(parsed.id ?? ''))) return null;
      return { value: parsed.v === null || parsed.v === undefined ? null : Number(parsed.v), id: String(parsed.id) };
    }
    if (!parsed || !parsed.d || !UUID_RE.test(String(parsed.id ?? ''))) return null;
    return { day: toDateIso(String(parsed.d)), ts: Number(parsed.t), id: String(parsed.id) };
  }

  /** cursor صفحهٔ بعد از آخرین ردیف */
  nextCursorOf(row, rankType) {
    if (!row) return null;
    if (rankType) {
      return this.encodeCursor({ v: row.rank_value === undefined ? null : row.rank_value, id: row.request_id });
    }
    return this.encodeCursor({ d: toJalaliDay(row.day_iso), t: Number(row.ts), id: row.request_id });
  }

  /**
   * شمارش کل فیلتر — یک کوئری ایندکس‌محور روی بازهٔ روز (بدون jsonb و بدون join).
   * برای بازه‌های بسیار بزرگ، تخمین برنامه‌ریز کافی است (سریع و بدون اسکن کامل).
   */
  async countForFilter(bankKey, table, where, values, filter) {
    // همان شرط‌های WHERE مسیر فهرست (شامل بازهٔ روز با $1/$2) دوباره استفاده می‌شوند
    const base = [where[0]];
    const params = filter.search ? [filter.fromIso, filter.toIso, bankKey] : [filter.fromIso, filter.toIso];
    const push = (value) => {
      params.push(value);
      return `$${params.length}`;
    };
    const { type, id, value, status, search, searchField, masks, metricColumnMap } = filter;
    if (type === 'flag' && id && masks[id]) base.push(`(s.flags & ${masks[id].toString()}) <> 0`);
    else if (type === 'cat' && id) {
      const catCode = this.registry[bankKey].cat.indexOf(id) + 1;
      if (catCode) {
        if (value !== undefined && value !== null && value !== '') {
          base.push(`s.cat_codes[${catCode}] = ${push(this.catDict.codeOf(bankKey, catCode, value))}`);
        } else base.push(`COALESCE(s.cat_codes[${catCode}], 0) > 0`);
      }
    } else if (type === 'metric' && id && metricColumnMap[id]) base.push(`s.${metricColumnMap[id]} IS NOT NULL`);
    else if (type === 'service' && id) {
      const index = this.registry[bankKey].service.indexOf(id);
      if (index >= 0) base.push(`((s.service_kinds >> ${BigInt(index) * 3n}) & 7) NOT IN (0, 1)`);
    } else if (type === 'slow') base.push('s.total_time_s > 4');
    else if (type === 'creditAlert') {
      if (id === 'overdue') base.push('s.has_overdue');
      else if (id === 'cheque') base.push('s.has_cheque');
      else base.push('(s.has_overdue OR s.has_cheque)');
    }
    else if (id && !['all', 'slow', 'creditAlert'].includes(type) && masks[id]) {
      base.push(`(s.flags & ${masks[id].toString()}) <> 0`);
    }
    if (status === 'success' || status === 'fail') base.push(`s.is_success = ${push(status === 'success')}`);
    if (search) base.push(databaseSearchClause(search, masks, push, searchField));
    const result = await this.db.query(
      `SELECT COUNT(*)::int AS n FROM ${table} s
        ${search ? 'LEFT JOIN sample_detail d ON d.bank = $3::text AND d.day = s.day AND d.request_id = s.request_id' : ''}
       WHERE ${base.join(' AND ')}`,
      params,
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  /**
   * `day_runs` در v2 ستون `day` نوع `date` دارد؛ API روز شمسی می‌خواهد.
   * این متد همان شکل ردیف v1 را برمی‌گرداند تا خروجی `/api/summary` یکسان بماند.
   */
  async runs(limit = 200) {
    const result = await this.db.query(
      `SELECT bank, day, mode, status, source_total, ingested_count, distinct_stored,
              skipped_other_method, error_count, success_count, fail_count, checkpoint,
              analysis_version, started_at, finished_at, error, updated_at
         FROM day_runs ORDER BY day DESC, bank LIMIT $1::int`,
      [Number(limit)],
    );
    return {
      rows: result.rows.map((row) => ({
        bank: row.bank,
        day: toJalaliDay(row.day),
        mode: row.mode,
        status: row.status,
        source_total: row.source_total,
        ingested_count: row.ingested_count ?? row.distinct_stored ?? 0,
        success_count: row.success_count ?? 0,
        fail_count: row.fail_count ?? 0,
        skipped_count: row.skipped_other_method ?? 0,
        checkpoint: row.checkpoint,
        analysis_version: row.analysis_version,
        started_at: row.started_at,
        finished_at: row.finished_at,
        error: row.error,
        updated_at: row.updated_at,
      })),
    };
  }

  /** `day_runs` برای بازه (buildDashboard) — همان شکل v1 */
  async runsRange(bankKey, from, to) {
    const [fromIso, toIso] = this.isoRange(from, to);
    const result = await this.db.query(
      `SELECT bank, day, mode, status, source_total, ingested_count, distinct_stored,
              skipped_other_method, error_count, success_count, fail_count, checkpoint,
              analysis_version, started_at, finished_at, error, updated_at
         FROM day_runs WHERE bank=$1 AND day BETWEEN $2::date AND $3::date ORDER BY day DESC`,
      [bankKey, fromIso, toIso],
    );
    return {
      rows: result.rows.map((row) => ({
        ...row,
        day: toJalaliDay(row.day),
        ingested_count: row.ingested_count ?? row.distinct_stored ?? 0,
        success_count: row.success_count ?? 0,
        fail_count: row.fail_count ?? 0,
        skipped_count: row.skipped_other_method ?? 0,
      })),
      rowCount: result.rows.length,
    };
  }

  /** جست‌وجوی ردیف بر اساس request_id (برای `/api/sample/:id`) */
  async byRequestId(table, requestId) {
    const bankKey = this.bankOf(table);
    const text = String(requestId ?? '').trim();
    if (!UUID_RE.test(text)) {
      // B4: شناسهٔ غیر-UUID در v2 وجود ندارد؛ خطای شفاف به‌جای UUID جعلی
      const error = new Error('شناسهٔ نمونه باید UUID باشد');
      error.statusCode = 400;
      error.meta = { code: 'invalidRequestId' };
      error.data = { message: { fa: 'شناسهٔ نمونه باید UUID معتبر باشد', en: 'request id must be a UUID' } };
      throw error;
    }
    const result = await this.db.query(
      `SELECT ${this.selection(bankKey)}
         ${this.joinDetail(table, bankKey)}
        WHERE s.request_id = $1::uuid`,
      [text.toLowerCase()],
    );
    return { rows: result.rows.map((row) => this.hydrate(bankKey, row)), rowCount: result.rows.length };
  }

  /** last/first stamp برای بازه (معادل انتخاب `display_extras.stamp` در v1) */
  async stampRange(table, from, to) {
    const [fromIso, toIso] = this.isoRange(from, to);
    const result = await this.db.query(
      `SELECT MIN(s.ts) AS first_ts, MAX(s.ts) AS last_ts FROM ${table} s
        WHERE s.day BETWEEN $1::date AND $2::date`,
      [fromIso, toIso],
    );
    const row = result.rows[0] || {};
    return {
      first: row.first_ts ? stampDigitsFromEpoch(row.first_ts) : null,
      last: row.last_ts ? stampDigitsFromEpoch(row.last_ts) : null,
    };
  }
}

module.exports = { V2Dialect, BANK_OF_TABLE };
