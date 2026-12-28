import './assets';
import type { Vellwyn } from '../../../sdk/sdk';
import { start } from './app';
import { gallery } from './gallery';

declare const vellwyn: Vellwyn;

if (vellwyn.view === 'page') gallery(vellwyn);
else start(vellwyn);
