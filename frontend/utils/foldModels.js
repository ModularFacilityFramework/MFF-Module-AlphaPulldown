// The model files of finished folds of a screen, read one after the other
// through this module's own route (it checks who may read them).
import { extensionOf, moorhenName } from '../components/OpenInMoorhen';

// folds: [{ ord, candidate }] -> [{ name, text }]
export async function fetchFoldModels(api, screen, folds) {
  const out = [];
  for (const fold of folds) {
    const res = await api.get(`/alphapulldown/screens/${screen.id}/folds/${fold.ord}/model`, { responseType: 'text', transformResponse: [d => d] });
    out.push({ name: `${moorhenName(screen.name, fold.candidate || 'fold', fold.ord)}.${extensionOf(res.data)}`, text: res.data });
  }
  return out;
}
