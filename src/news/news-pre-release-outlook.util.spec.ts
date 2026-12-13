import { buildSurpriseScenarios } from './news-pre-release-outlook.util';

describe('buildSurpriseScenarios', () => {
  it('CPI hotter → bearish gold on beat', () => {
    const lines = buildSurpriseScenarios({
      event: 'US CPI YoY',
      forecast: '3.2',
      previous: '3.1',
    });
    expect(lines.some((l) => /Hotter.*XAU likely ↓/i.test(l))).toBe(true);
    expect(lines.some((l) => /Softer.*XAU likely ↑/i.test(l))).toBe(true);
  });

  it('unemployment inverse on beat', () => {
    const lines = buildSurpriseScenarios({
      event: 'Initial Jobless Claims',
      forecast: '220',
      previous: '215',
    });
    expect(lines.some((l) => /Above.*XAU likely ↑/i.test(l))).toBe(true);
  });
});