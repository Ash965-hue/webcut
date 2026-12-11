import type { Clip } from '../model/types';
import type { MenuItem } from './ContextMenu';
import * as A from '../actions';
import { project, time, ui, toast } from '../model/store';
import { getClip, linked, setSpeed, makeClip, findFreeTrack } from '../model/ops';
import { uid } from '../model/util';

const LABELS = ['#2b4680', '#7a2f58', '#17614a', '#6e5620', '#5b2f8a', '#8a3b2f', '#2f7a85', '#444a57'];

export function clipMenu(c: Clip): MenuItem[] {
  const p = project.get();
  const hasLinkedAudio = c.type === 'video' && linked(p, c).some((l) => l.type === 'audio');
  const items: MenuItem[] = [
    { label: 'Split at playhead', kbd: 'S', action: A.split },
    { label: 'Cut', kbd: 'Ctrl+X', action: A.cut },
    { label: 'Copy', kbd: 'Ctrl+C', action: A.copy },
    { label: 'Paste at playhead', kbd: 'Ctrl+V', action: A.paste },
    { label: 'Duplicate', kbd: 'Ctrl+D', action: A.duplicate },
    { sep: true },
    { label: 'Delete', kbd: 'Del', action: () => A.del(false), danger: true },
    { label: 'Ripple delete', kbd: 'Shift+Del', action: () => A.del(true), danger: true },
    { sep: true },
    { label: c.link ? 'Unlink audio/video' : 'Link selected clips', kbd: 'Ctrl+L', action: A.toggleLink },
  ];
  if (c.type === 'video' && !hasLinkedAudio && p.media.find((m) => m.id === c.mediaId)?.hasAudio)
    items.push({
      label: 'Restore linked audio',
      action: () =>
        project.apply((d) => {
          const v = getClip(d, c.id)!;
          const l = v.link || uid();
          v.link = l;
          const tr = findFreeTrack(d, 'audio', v.start, v.start + v.duration);
          d.clips.push(makeClip({ trackId: tr.id, type: 'audio', start: v.start, duration: v.duration, in: v.in, speed: v.speed, reverse: v.reverse, mediaId: v.mediaId, name: v.name, link: l }));
        }),
    });
  if (c.type === 'video' || c.type === 'audio') {
    items.push(
      { sep: true },
      {
        label: 'Speed…',
        action: () => {
          const v = prompt('Playback speed (0.1 – 16). E.g. 0.5 = slow motion, 2 = fast', String(c.speed));
          const n = Number(v);
          if (v !== null && n >= 0.1 && n <= 16) project.apply((d) => setSpeed(d, c.id, n));
        },
      },
      { label: c.reverse ? 'Play forward' : 'Reverse clip', action: () => A.updateClips([c.id, ...linked(p, c).map((l) => l.id)], (x) => (x.reverse = !x.reverse)) },
    );
    if (c.type === 'video') items.push({ label: 'Freeze frame at playhead', action: A.freezeFrame });
  }
  items.push(
    { sep: true },
    {
      label: 'Rename…',
      action: () => {
        const n = prompt('Clip name', c.name);
        if (n) A.updateClips([c.id], (x) => (x.name = n));
      },
    },
    {
      label: 'Color label',
      action: () => {
        const i = (LABELS.indexOf(c.label || '') + 1) % (LABELS.length + 1);
        A.updateClips(ui.get().selection, (x) => (x.label = LABELS[i]));
      },
    },
    { label: 'Open in Inspector', action: () => ui.patch({ selection: [c.id] }) },
    { label: 'Jump to clip start', action: () => time.set(c.start) },
    { label: 'AI tools…', action: () => ui.patch({ leftTab: 'ai' }) },
  );
  void toast;
  return items;
}
