import { describe, expect, it } from 'vitest';
import { isVercelPreviewEnv } from './vercel-env';

describe('isVercelPreviewEnv', () => {
  it('prepoznaje samo Vercel preview', () => {
    expect(isVercelPreviewEnv({ VERCEL_ENV: 'preview' })).toBe(true);
    expect(isVercelPreviewEnv({ VERCEL_ENV: ' Preview ' })).toBe(true);
  });

  it('pušta produkciju, development i lokalni rad bez varijable', () => {
    expect(isVercelPreviewEnv({ VERCEL_ENV: 'production' })).toBe(false);
    expect(isVercelPreviewEnv({ VERCEL_ENV: 'development' })).toBe(false);
    expect(isVercelPreviewEnv({})).toBe(false);
    expect(isVercelPreviewEnv({ VERCEL_ENV: '' })).toBe(false);
  });
});
