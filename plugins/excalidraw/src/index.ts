import './assets';
import type { Vellwyn } from '../../../sdk/sdk';
import { start } from './app';
import { gallery } from './gallery';

declare const vellwyn: Vellwyn;

// The drawing runs behind the bar of pinned tabs; the styles lift only the buttons by this much.
const lift = ({ bottomInset }: { bottomInset: number }) =>
  document.documentElement.style.setProperty('--bottom-inset', `${bottomInset}px`);
lift({ bottomInset: vellwyn.bottomInset });
vellwyn.onBottomInset(lift);

if (vellwyn.view === 'page') gallery(vellwyn);
else start(vellwyn);
