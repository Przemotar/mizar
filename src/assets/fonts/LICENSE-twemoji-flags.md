# twemoji-flags.woff2

`twemoji-flags.woff2` is a subset of "Twemoji Country Flags" from
[country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) 0.1.10
(itself a subset of [Twemoji Mozilla](https://github.com/mozilla/twemoji-colr) 0.6.0), cut down
with fonttools' `pyftsubset` to the regional indicator symbols U+1F1E6-1F1FF and the ligatures
that join two of them into a country flag:

```
pyftsubset TwemojiCountryFlags.woff2 --unicodes="U+1F1E6-1F1FF" --layout-features='*' --flavor=woff2
```

## Visual design: CC BY 4.0

The emoji art comes from [Twemoji](https://github.com/twitter/twemoji), copyright 2020 Twitter,
Inc and other contributors, and is used and redistributed under the Creative Commons Attribution
4.0 International licence: https://creativecommons.org/licenses/by/4.0/legalcode
The flag glyphs were subset from the original font; the art itself is unchanged.

## Polyfill font subset: MIT

Copyright (c) 2022 TalkJS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
