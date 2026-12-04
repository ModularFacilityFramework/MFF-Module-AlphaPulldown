// The proteomes the Library tab suggests before any search: model organisms
// the facility's users ask for. The ids were checked against UniProt 2026_04
// (04/12/2026). Sizes and counts are read live from UniProt, not kept here.
//
// emblFeatures: EMBL's precomputed AlphaPulldown features exist for this
// proteome. They are AlphaFold 2 features, not the AlphaFold 3 input this
// module builds, so they do not replace building them here.
const SUGGESTED = [
  { upid: 'UP000000625', name: 'Escherichia coli K12', emblFeatures: true },
  { upid: 'UP000001584', name: 'Mycobacterium tuberculosis H37Rv', emblFeatures: false },
  { upid: 'UP000001364', name: 'Caulobacter crescentus NA1000', emblFeatures: false },
  { upid: 'UP000001816', name: 'Caulobacter crescentus CB15', emblFeatures: false },
  { upid: 'UP000061809', name: 'Bacteroides cellulosilyticus WH2', emblFeatures: false },
  { upid: 'UP000008524', name: 'Trypanosoma brucei brucei TREU927 (strain 927/4 GUTat10.1)', emblFeatures: false },
  { upid: 'UP000000757', name: 'Mycolicibacterium smegmatis mc2155', emblFeatures: false }
];

module.exports = { SUGGESTED };
