// A model's 3D view: core's structure viewer (computed molecular surface,
// about 35% transparent, with the C-alpha trace inside it; colour by chain,
// pLDDT or B-factor; drag to turn, wheel to zoom). It is given the model's
// text and nothing else.
import React, { useMemo } from 'react';
import { useCoreApi } from '../../utils/pageState';
import { extensionOf } from '../OpenInMoorhen';

function ModelViewer({ text, rememberAs }) {
  const { StructureViewer } = useCoreApi().ui;
  const format = extensionOf(text) === 'cif' ? 'mmcif' : 'pdb';
  const file = useMemo(() => new Blob([text], { type: 'text/plain' }), [text]);
  if (!StructureViewer) return <p className="mff-muted">Needs MFF-core 0.1.409 for the 3D view.</p>;
  return <StructureViewer file={file} format={format} colorBy="chain" surface opacity={0.35} height={420} rememberAs={rememberAs} />;
}

export default ModelViewer;
