import { describe, expect, it } from 'vitest';
import { TRANSLATIONS } from '../translations.js';
import { formatItemsSummary } from '../components/Badges.js';

describe('translations parity (EN / TA / HI)', () => {
  it('has identical translation keys in Tamil and Hindi with zero empty strings', () => {
    const taKeys = Object.keys(TRANSLATIONS.ta).sort();
    const hiKeys = Object.keys(TRANSLATIONS.hi).sort();

    expect(taKeys.length).toBeGreaterThan(80);
    expect(taKeys).toEqual(hiKeys);

    for (const key of taKeys) {
      expect(TRANSLATIONS.ta[key].trim().length, `empty ta value for "${key}"`).toBeGreaterThan(0);
      expect(TRANSLATIONS.hi[key].trim().length, `empty hi value for "${key}"`).toBeGreaterThan(0);
    }
  });

  it('formats item counts accurately in English, Tamil, and Hindi', () => {
    const items = { blankets: 1, adultJackets: 2, kidsJackets: 1 };

    expect(formatItemsSummary(items)).toBe('1 blanket · 3 jackets');
    expect(formatItemsSummary(items, (s) => TRANSLATIONS.ta[s] ?? s)).toBe(
      `1 ${TRANSLATIONS.ta.blanket} · 3 ${TRANSLATIONS.ta.jackets}`
    );
    expect(formatItemsSummary(items, (s) => TRANSLATIONS.hi[s] ?? s)).toBe(
      `1 ${TRANSLATIONS.hi.blanket} · 3 ${TRANSLATIONS.hi.jackets}`
    );
    expect(formatItemsSummary({ blankets: 0, adultJackets: 0, kidsJackets: 0 }, (s) => TRANSLATIONS.ta[s] ?? s)).toBe(
      TRANSLATIONS.ta['0 items']
    );
  });
});
