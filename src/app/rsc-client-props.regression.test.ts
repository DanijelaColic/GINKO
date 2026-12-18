/**
 * Regresija: funkcije u propsima Client Componenta ruše RSC render
 * (homepage / rooms) iako HTTP može ostati 200 s error UI-jem.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const SRC = path.join(ROOT, 'src');

const FUNCTION_PROP_IN_OBJECT =
  /(?:^|[,{]\s*)([A-Za-z_$][\w$]*)\s*:\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)/gm;

/** next-intl t.rich callbackovi ostaju na serveru — nisu client props. */
const SERVER_ONLY_RICH_CALLBACK_KEYS = new Set([
  'emailLink',
  'houseRules',
  'privacy',
  'azop',
  'cookies',
]);

function walkFiles(dir: string, pred: (file: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next') continue;
      out.push(...walkFiles(full, pred));
      continue;
    }
    if (pred(full)) out.push(full);
  }
  return out;
}

function isClientSource(src: string): boolean {
  return /^\s*(['"])use client\1/m.test(src);
}

function rel(file: string): string {
  return path.relative(ROOT, file).replaceAll('\\', '/');
}

function extractObjectLiteral(src: string, constName: string): string | null {
  const start = src.indexOf(`const ${constName} = {`);
  if (start < 0) return null;
  const brace = src.indexOf('{', start);
  let depth = 0;
  for (let i = brace; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(brace, i + 1);
    }
  }
  return null;
}

describe('RSC → Client Component props moraju biti serijalizirani', () => {
  it('listing server stranice ne smiju slati formatFromPriceNote funkciju', () => {
    const home = fs.readFileSync(
      path.join(SRC, 'app/(public)/page.tsx'),
      'utf8',
    );
    const rooms = fs.readFileSync(
      path.join(SRC, 'app/(public)/rooms/page.tsx'),
      'utf8',
    );

    for (const [file, src] of [
      ['page.tsx', home],
      ['rooms/page.tsx', rooms],
    ] as const) {
      expect(src, file).not.toMatch(/formatFromPriceNote/);
      expect(src, file).toMatch(/fromPriceNoteBySlug/);
    }

    const availabilityLabels = extractObjectLiteral(home, 'availabilityLabels');
    const cardLabels = extractObjectLiteral(rooms, 'cardLabels');
    expect(availabilityLabels, 'availabilityLabels').toBeTruthy();
    expect(cardLabels, 'cardLabels').toBeTruthy();

    for (const [name, block] of [
      ['availabilityLabels', availabilityLabels],
      ['cardLabels', cardLabels],
    ] as const) {
      FUNCTION_PROP_IN_OBJECT.lastIndex = 0;
      const keys: string[] = [];
      let match: RegExpExecArray | null;
      while ((match = FUNCTION_PROP_IN_OBJECT.exec(block ?? ''))) {
        keys.push(match[1]);
      }
      expect(keys, `${name} function props: ${keys.join(', ')}`).toEqual([]);
    }
  });

  it('Client Components ne smiju primati funkcijske formatFromPriceNote props', () => {
    const clientFiles = [
      'components/hotel/AvailabilitySection.tsx',
      'components/hotel/RoomCard.tsx',
      'components/hotel/RoomDetailModal.tsx',
      'components/hotel/RoomGrid.tsx',
    ];
    for (const file of clientFiles) {
      const src = fs.readFileSync(path.join(SRC, file), 'utf8');
      expect(src, file).not.toMatch(/formatFromPriceNote/);
      expect(src, file).not.toMatch(
        /formatFromPriceNote\??:\s*\([^)]*\)\s*=>/,
      );
    }
  });

  it('server page/layout datoteke ne smiju imati funkcijske vrijednosti u client label objektima', () => {
    const appFiles = walkFiles(path.join(SRC, 'app'), (file) =>
      /\.(tsx|ts)$/.test(file) &&
      !file.endsWith('.test.ts') &&
      !file.endsWith('.test.tsx'),
    );

    const leaks: string[] = [];
    for (const file of appFiles) {
      const src = fs.readFileSync(file, 'utf8');
      if (isClientSource(src)) continue;
      if (!src.includes("from '@/components/") && !src.includes('from "@/components/')) {
        continue;
      }

      FUNCTION_PROP_IN_OBJECT.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = FUNCTION_PROP_IN_OBJECT.exec(src))) {
        const key = match[1];
        if (SERVER_ONLY_RICH_CALLBACK_KEYS.has(key)) continue;
        leaks.push(`${rel(file)}:${key}`);
      }
    }

    expect(leaks, leaks.join('\n')).toEqual([]);
  });
});
