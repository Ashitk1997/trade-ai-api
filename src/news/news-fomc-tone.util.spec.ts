import { scoreFomcText } from './news-fomc-tone.util';
import { parseMetricValue } from './news-fundamental-rules';

describe('scoreFomcText', () => {
  it('detects hawkish tone', () => {
    const r = scoreFomcText('The committee remains restrictive to address inflation and may tighten further.');
    expect(r.tone).toBe('HAWKISH');
  });

  it('detects dovish tone', () => {
    const r = scoreFomcText('The committee is patient and could cut rates if data softens with accommodative policy.');
    expect(r.tone).toBe('DOVISH');
  });
});

describe('parseMetricValue TE suffix', () => {
  it('parses 178K', () => {
    expect(parseMetricValue('178K')).toBe(178000);
  });
});