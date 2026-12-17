const test = require('node:test');
const assert = require('node:assert');
const { parseUniprotFasta } = require('./proteomeIndex');

const FASTA = `>sp|P0A7Z4|RPOA_ECOLI DNA-directed RNA polymerase subunit alpha OS=Escherichia coli (strain K12) OX=83333 GN=rpoA PE=1 SV=1
MQGSVTEFLKPRLVDIEQVSSTHAKVTLEP
IDGVLHEYSTKEGVQEDILEILLNLKGLAV
>tr|A0A0A0|A0A0A0_ECOLI Uncharacterized protein OS=Escherichia coli OX=562 PE=4 SV=1
MKKKKKKKKKKKKKKK
>not-uniprot header
MKKKKKKKKKKKKKKK
`;

test('parses accession, entry, gene, description, organism, reviewed, length', () => {
  const entries = parseUniprotFasta(FASTA);
  assert.strictEqual(entries.length, 2); // the non-UniProt header is skipped
  const { accession, entry, gene, description, organism, reviewed, length } = entries[0];
  assert.deepStrictEqual({ accession, entry, gene, description, organism, reviewed, length }, {
    accession: 'P0A7Z4',
    entry: 'RPOA_ECOLI',
    gene: 'rpoA',
    description: 'DNA-directed RNA polymerase subunit alpha',
    organism: 'Escherichia coli (strain K12)',
    reviewed: true,
    length: 60
  });
  assert.strictEqual(entries[1].gene, '');
  assert.strictEqual(entries[1].reviewed, false);
});
