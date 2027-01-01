// Every state the database can hold has a label: a page never shows a raw value such as "pre_game_selection".
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { resolveStatus } from './display';
import { STAGE_STATUS } from './competition';

const DB = join(process.cwd(), '../core/src/db');
it('labels every stored state', () => {
  const missing = new Set<string>();
  for (const f of readdirSync(DB).filter((x) => x.startsWith('collections'))) {
    let doc = '';
    for (const line of readFileSync(join(DB, f), 'utf8').split('\n')) {
      doc = /(?:interface|type) (\w+)/.exec(line)?.[1] ?? doc;
      for (const m of line.matchAll(/\b(?:state|status): ((?:'\w+'(?: \| )?)+)/g))
        for (const s of m[1]!.matchAll(/'(\w+)'/g)) if (!(doc === 'StageDoc' ? STAGE_STATUS[s[1]!] : resolveStatus(s[1]!).fa !== s[1])) missing.add(`${doc}:${s[1]}`);
    }
  }
  expect([...missing]).toEqual([]);
});
