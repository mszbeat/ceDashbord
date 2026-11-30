'use strict';
// Shared shape contract for TashilatItem only. Never rewrite the raw record or unwrap envelopes.
const validItem = value => value !== null && typeof value === 'object'
  && !Array.isArray(value) && Object.keys(value).length > 0;
function normalizeFacilities(value) {
  if (value === undefined) return {kind:'missing',items:[]};
  if (value === null) return {kind:'null',items:[]};
  if (Array.isArray(value)) {
    if (!value.length) return {kind:'emptyArray',items:[]};
    const items=value.filter(validItem);
    return {kind:items.length===value.length?null:'invalidItems',items};
  }
  if (validItem(value)) return {kind:null,items:[value]};
  return {kind:value && typeof value==='object'?'emptyObject':'invalidFacility',items:[]};
}
const facilityKind = value => normalizeFacilities(value).kind;
const hasFacilities = value => normalizeFacilities(value).items.length > 0;
function mellatRole(item) {
  const category = item?.DasteBandi;
  if (category !== 0 && category !== 1 && typeof category !== 'string') return null;
  const normalized = String(category).trim();
  return normalized === '0' || normalized === '1' ? Number(normalized) : null;
}
function mellatRoleItems(value, role) {
  return normalizeFacilities(value).items.filter((item) => mellatRole(item) === Number(role));
}
function mellatRolesValid(value) {
  const normalized = normalizeFacilities(value);
  return normalized.kind === null && normalized.items.every((item) => mellatRole(item) !== null);
}
module.exports={normalizeFacilities,facilityKind,hasFacilities,mellatRoleItems,mellatRolesValid};
