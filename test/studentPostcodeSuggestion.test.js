import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestPostcode } from '../public/js/studentPostcodeSuggestion.js';

const address = { province: 'จังหวัดตัวอย่าง', district: 'อำเภอตัวอย่าง', subdistrict: 'ตำบลตัวอย่าง' };
const row = { ...address, zipcode: '53000' };

test('Complete matching address returns one valid postcode despite repeated history rows', () => {
    assert.equal(suggestPostcode([row, { ...row }, { ...row, zipcode: ' 53000 ' }], address), '53000');
    assert.deepEqual(address, { province: 'จังหวัดตัวอย่าง', district: 'อำเภอตัวอย่าง', subdistrict: 'ตำบลตัวอย่าง' });
});
test('Missing address parts never infer a postcode from a broad partial match', () => {
    for (const key of Object.keys(address)) assert.equal(suggestPostcode([row], { ...address, [key]: ' ' }), '');
});
test('Different district or subdistrict and unknown addresses cannot borrow another postcode', () => {
    for (const key of Object.keys(address)) assert.equal(suggestPostcode([row], { ...address, [key]: 'ที่อื่น' }), '');
    assert.equal(suggestPostcode([], address), ''); assert.equal(suggestPostcode(undefined, address), '');
});
test('Conflicting full-address postcodes require manual selection rather than a guess', () => {
    assert.equal(suggestPostcode([row, { ...row, zipcode: '53001' }], address), '');
});
test('Only five digit postcode history is eligible, with surrounding whitespace normalized', () => {
    const invalid = ['', '5300', '530000', 'ABCDE', null].map(zipcode => ({ ...row, zipcode }));
    assert.equal(suggestPostcode(invalid, address), '');
    assert.equal(suggestPostcode([...invalid, row], { ...address, district: ` ${address.district} ` }), '53000');
});
