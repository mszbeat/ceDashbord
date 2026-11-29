'use client';

/** Compact recent job status cards for the admin dashboard. */
import React from 'react';
import { faNum, formatDateTimeFa, jobFilterSummary, jobProgressPercent, StatusBadge } from './format';

export type AdminJobStep = {
  bank?: string;
  bankLabel?: string;
  day?: string | number;
  status?: string | null;
  error?: string | null;
  liveProgress?: {
    checkpoint?: number;
    source_total?: number | null;
    success_count?: number;
    fail_count?: number;
  } | null;
  result?: {
    source_total?: number;
    processed?: number;
    success?: number;
    fail?: number;
    rebuild?: boolean;
    deleted?: number;
  } | null;
};

export type AdminJob = {
  id: string | number;
  source?: string;
  status?: string | null;
  createdAt?: string;
  conflictStrategy?: string;
  totalSteps?: number;
  completedSteps?: number;
  failedSteps?: number;
  filters?: Record<string, any> | null;
  steps?: AdminJobStep[];
};

const createdAtMs = (job: AdminJob) => {
  const value = Date.parse(job.createdAt || '');
  return Number.isFinite(value) ? value : 0;
};

export default function JobsMonitor({ jobs }: { jobs?: AdminJob[] | null }) {
  const allJobs = jobs ?? [];
  const recentJobs = [...allJobs]
    .sort((a, b) => createdAtMs(b) - createdAtMs(a))
    .slice(0, 5);

  return (
    <section className="adm-card adm-jobs-monitor" aria-label="وضعیت اجراهای تحلیل">
      <div className="adm-section-head">
        <div>
          <h2>وضعیت اجراهای تحلیل</h2>
          {allJobs.length > 0 && (
            <small className="adm-jobs-limit-note">
              نمایش {faNum(recentJobs.length)} اجرای اخیر{allJobs.length > recentJobs.length ? ` از ${faNum(allJobs.length)}` : ''}
            </small>
          )}
        </div>
        {Boolean(recentJobs.some((job) => job.status === 'running')) && (
          <span className="adm-badge run">⟳ در حال تحلیل...</span>
        )}
      </div>

      {!recentJobs.length ? (
        <p className="adm-jobs-empty">اجرایی ثبت نشده است.</p>
      ) : (
        <div className="adm-job-list">
          {recentJobs.map((job) => {
            const finishedSteps = Number(job.completedSteps || 0) + Number(job.failedSteps || 0);
            const pct = jobProgressPercent(job);
            const steps = job.steps ?? [];
            const runningStep = steps.find((step) => step.status === 'running');
            const failedStep = steps.find((step) => step.status === 'failed' || step.error);
            const strategy = job.conflictStrategy === 'rebuild' ? 'بازسازی کامل (Rebuild)' : 'بروزرسانی (Upsert)';
            const meta = [
              `شروع: ${formatDateTimeFa(job.createdAt)}`,
              `استراتژی: ${strategy}`,
              ...jobFilterSummary(job.filters),
            ].join(' · ');

            return (
              <article className="adm-job-card" key={job.id}>
                <div className="adm-job-head">
                  <div className="adm-job-main">
                    <div className="adm-job-title-line">
                      <strong className="adm-job-title">
                        {job.source === 'cron'
                          ? '⏰ اجرای خودکار کران شبانه'
                          : job.source === 'cron_manual'
                            ? '▶ اجرای فوری تنظیمات کران'
                            : '🛠 اجرای دستی ادمین'}
                      </strong>
                      <small className="adm-job-id adm-ltr" title={String(job.id)}>({job.id})</small>
                    </div>
                    <div className="adm-job-meta" title={meta}>{meta}</div>
                  </div>
                  <div className="adm-job-state">
                    <span className="adm-job-step-count">
                      {faNum(finishedSteps)} از {faNum(job.totalSteps)} گام
                    </span>
                    <StatusBadge status={job.status} />
                  </div>
                </div>

                <div className="adm-job-progress-row">
                  <div
                    className="adm-progress-track"
                    role="progressbar"
                    aria-label={`پیشرفت اجرای ${job.id}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                  >
                    <div
                      className="adm-progress-bar"
                      style={{ width: `${job.status === 'running' ? Math.max(pct, 8) : pct}%` }}
                    />
                  </div>
                  <small>{faNum(pct)}٪</small>
                </div>

                {runningStep && (
                  <div className="adm-job-step-highlight is-running">
                    <b>در حال اجرا:</b> {runningStep.bankLabel || runningStep.bank || 'بانک'} — روز{' '}
                    <b className="adm-ltr">{faNum(runningStep.day)}</b>
                    {runningStep.liveProgress && (
                      <span>
                        {' '}· چک‌پوینت {faNum(runningStep.liveProgress.checkpoint)} از{' '}
                        {faNum(runningStep.liveProgress.source_total ?? '؟')}
                      </span>
                    )}
                  </div>
                )}
                {failedStep && (
                  <div className="adm-job-step-highlight is-error" title={failedStep.error || 'گام ناموفق'}>
                    <b>{failedStep.bankLabel || failedStep.bank || 'گام ناموفق'}:</b>{' '}
                    {failedStep.error || 'اجرای این گام ناموفق بود.'}
                  </div>
                )}

                {steps.length > 0 && (
                  <details className="adm-job-steps">
                    <summary>
                      <span>جزئیات گام‌ها</span>
                      <span className="adm-job-steps-count">{faNum(steps.length)} گام</span>
                    </summary>
                    <div className="adm-step-list">
                      {steps.map((step, idx) => (
                        <div className="adm-step-item" key={`${step.bank}-${step.day}-${idx}`}>
                          <div className="adm-step-title">
                            <strong>{step.bankLabel || step.bank || 'بانک'}</strong>
                            <span>روز <b className="adm-ltr">{faNum(step.day)}</b></span>
                          </div>
                          <div className="adm-step-data">
                            {step.status === 'running' && step.liveProgress && (
                              <span className="adm-step-live">
                                چک‌پوینت: {faNum(step.liveProgress.checkpoint)} /{' '}
                                {faNum(step.liveProgress.source_total ?? '؟')} · موفق:{' '}
                                {faNum(step.liveProgress.success_count)} · ناموفق:{' '}
                                {faNum(step.liveProgress.fail_count)}
                              </span>
                            )}
                            {step.result && (
                              <span>
                                منبع: <b>{faNum(step.result.source_total)}</b> · پردازش:{' '}
                                <b>{faNum(step.result.processed)}</b> · موفق:{' '}
                                <b className="adm-text-success">{faNum(step.result.success)}</b> · ناموفق:{' '}
                                <b className="adm-text-failure">{faNum(step.result.fail)}</b>
                                {step.result.rebuild ? ` · حذف قبلی: ${faNum(step.result.deleted)}` : ''}
                              </span>
                            )}
                            {step.error && <span className="adm-step-error" title={step.error}>{step.error}</span>}
                            <StatusBadge status={step.status} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
