// History is a source of suggestions, not a complete national address list.
// Require a complete address and one unambiguous valid postcode; never guess.
export function suggestPostcode(rows, address) {
    const text = value => String(value ?? '').trim().normalize('NFC');
    const names = ['province', 'district', 'subdistrict'];
    if (!names.every(name => text(address[name]))) return '';
    const postcodes = new Set((rows || [])
        .filter(row => names.every(name => text(row[name]) === text(address[name])))
        .map(row => text(row.zipcode))
        .filter(value => /^\d{5}$/.test(value)));
    return postcodes.size === 1 ? [...postcodes][0] : '';
}
