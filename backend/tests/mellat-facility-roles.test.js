'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBanks } = require('../services/evaluator/legacy/src/banks');

test('Mellat Samat analytics separate principal and guarantor roles by DasteBandi', () => {
  const banks = loadBanks({ minNull: 3 });
  const mellat = banks.tavan_mellat;
  const sample = {
    input: { data: { samatFacilities: { TashilatItem: [
      { DasteBandi: 1, ArzCD: 'IRR', BnkCD: '11', AmOriginal: '100', AmBenefit: '10', AmBedehiKol: '70', AmMoavagh: '0' },
      { DasteBandi: '1', ArzCD: 'IRR', BnkCD: '12', AmOriginal: '200', AmBenefit: '20', AmBedehiKol: '80', AmMoavagh: '0' },
      { DasteBandi: 0, ArzCD: 'IRR', BnkCD: '13', AmOriginal: '900', AmBenefit: '90', AmBedehiKol: '990', AmMoavagh: '500' },
    ] } } },
    output: { message: { fa: 'بدهی معوق دارید' } },
  };
  const collected = mellat.collected(sample);
  const info = mellat.facilityInfo(collected, sample);
  const metric = (id) => mellat.metrics.find((spec) => spec.id === id);

  assert.equal(info.items.length, 2, 'main-role Samat analyses use DasteBandi=1 only');
  assert.equal(info.guarantorItems.length, 1, 'guarantor items are counted separately');
  assert.equal(info.sums.AmOriginal, 300, 'guarantor amounts do not enter principal-role totals');
  assert.equal(metric('facilityCount').value(collected, sample), 2);
  assert.equal(metric('facilityGuarantorCount').value(collected, sample), 1);
  assert.equal(metric('facilityGuarantorCount').label, 'تعداد تسهیلات جاری در نقش ضامن هر گزارش');
  assert.equal(mellat.flags.find((flag) => flag.id === 'tashilatFull').test(collected, sample), true);
  assert.equal(mellat.creditSources.facilities(collected, sample).length, 2, 'credit alerts inspect principal-role loans only');
});

test('guarantor-only Mellat report has zero principal loans and a separate guarantor count', () => {
  const mellat = loadBanks({ minNull: 3 }).tavan_mellat;
  const sample = { input: { data: { samatFacilities: { TashilatItem: [
    { DasteBandi: 0, AmOriginal: '500' }, { DasteBandi: '0', AmOriginal: '700' },
  ] } } } };
  const collected = mellat.collected(sample);
  assert.equal(mellat.metrics.find((spec) => spec.id === 'facilityCount').value(collected, sample), 0);
  assert.equal(mellat.metrics.find((spec) => spec.id === 'facilityGuarantorCount').value(collected, sample), 2);
  assert.equal(mellat.flags.find((flag) => flag.id === 'facilityEmpty').test(collected, sample), true);
});

test('reports with an unclassified Mellat role are omitted from role-count quartiles', () => {
  const mellat = loadBanks({ minNull: 3 }).tavan_mellat;
  const sample = { input: { data: { samatFacilities: { TashilatItem: [
    { DasteBandi: 1, AmOriginal: '300' }, { AmOriginal: '200' },
  ] } } } };
  const collected = mellat.collected(sample);
  assert.equal(mellat.metrics.find((spec) => spec.id === 'facilityCount').value(collected, sample), null);
  assert.equal(mellat.metrics.find((spec) => spec.id === 'facilityGuarantorCount').value(collected, sample), null);
});

test('other-bank facility counts continue to include their full facility list', () => {
  const resalat = loadBanks({ minNull: 3 }).tavan_resalat;
  const sample = { input: { data: { collectedData: { samatFacilities: { tashilat: { TashilatItem: [
    { DasteBandi: 0 }, { DasteBandi: 1 },
  ] } } } } } };
  assert.equal(resalat.facilityInfo(resalat.collected(sample), sample).items.length, 2);
});
