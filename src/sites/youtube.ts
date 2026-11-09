// Content script entry for www.youtube.com (bundled to dist/youtube.js, with eye.css + youtube.css).

import { youtube } from '../adapters/youtube';
import { start } from '../core/content';

start(youtube);
