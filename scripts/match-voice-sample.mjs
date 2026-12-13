import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const samplePath =
  process.argv[2] ||
  'C:/Users/AshnikTech/Downloads/Telegram Desktop/priyjit-forex-alert (3).mp3';

const { MsEdgeTTS } = await import('msedge-tts');

const sample = readFileSync(samplePath);
const outDir = join(dirname(fileURLToPath(import.meta.url)), '../.voice-match');
mkdirSync(outDir, { recursive: true });

const speeches = [
  'Attention! Trade Nexus voice test. Stop loss trail zala ahe. हा voice alert test आहे. Trade घेण्यापूर्वी confirmation आणि risk तपासा. हा फक्त alert आहे.',
  'Attention! XAUUSD Telegram signal. XAUUSD Buy signal detect झाला आहे. Trade घेण्यापूर्वी confirmation आणि risk तपासा. हा फक्त alert आहे.',
  'Attention! EURUSD Buy signal detect झाला आहे.',
  'Attention! EURUSD signal detect झाला आहे. Buy side consider करा.',
  'Attention! Gold buy signal detect झाला आहे.',
  'Attention! Forex buy alert.',
  'EURUSD buy signal झाला आहे.',
  'Stop loss trail zala ahe.',
];

const voice = 'mr-IN-AarohiNeural';

console.log('sample bytes:', sample.length);

let best = { delta: Infinity, speech: '', bytes: 0, opts: {} };

for (const speech of speeches) {
  for (const opts of [{}, { rate: 1.05 }, { rate: 1.08 }, { rate: 0.98 }]) {
    const tts = new MsEdgeTTS();
    try {
      await tts.setMetadata(voice, 'audio-24khz-48kbitrate-mono-mp3');
      const { audioStream } = tts.toStream(speech, opts);
      const chunks = [];
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('timeout')), 25000);
        audioStream.on('data', (c) => chunks.push(c));
        audioStream.on('end', () => {
          clearTimeout(t);
          resolve();
        });
        audioStream.on('error', reject);
      });
      const buf = Buffer.concat(chunks);
      const delta = Math.abs(buf.length - sample.length);
      if (delta < best.delta) best = { delta, speech, bytes: buf.length, opts, buf };
    } catch (e) {
      console.log('FAIL', speech.slice(0, 40), e.message);
    } finally {
      try {
        tts.close();
      } catch {
        /* ignore */
      }
    }
  }
}

console.log('BEST', best.delta, best.bytes, JSON.stringify(best.opts), best.speech);
writeFileSync(join(outDir, 'best-candidate.mp3'), best.buf);
writeFileSync(join(outDir, 'reference-sample.mp3'), sample);