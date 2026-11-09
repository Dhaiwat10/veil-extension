// Content script entry for x.com / twitter.com (bundled to dist/x.js, with eye.css + x.css).

import { x } from '../adapters/x';
import { start } from '../core/content';

start(x);
