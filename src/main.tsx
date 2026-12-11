import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import { restore, startAutosave } from './storage/persist';
import { ui } from './model/store';

async function boot() {
  ui.patch({ busy: { label: 'Restoring last session…', progress: -1 } });
  await restore();
  ui.patch({ busy: null });
  startAutosave();
}

createRoot(document.getElementById('root')!).render(<App />);
boot();

// Scripting/debug handle (also used by automated tests)
import { project as _project, time as _time, ui as _ui } from './model/store';
import { player as _player } from './engine/player';
import * as _ops from './model/ops';
(window as any).webcut = { project: _project, time: _time, ui: _ui, player: _player, ops: _ops };
