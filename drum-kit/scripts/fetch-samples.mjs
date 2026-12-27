import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../public/samples');

const HEADERS = {
  'User-Agent': 'drum-deck-sample-fetcher',
  Accept: 'application/vnd.github+json',
};

const AUDIO_EXT = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a']);

function isAudio(p) {
  return AUDIO_EXT.has(path.extname(p).toLowerCase());
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function getRepoTree(owner, repo, branch = 'master') {
  try {
    const data = await fetchJson(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
    );
    return { branch, files: (data.tree || []).filter((t) => t.type === 'blob' && isAudio(t.path)) };
  } catch {
    const alt = branch === 'master' ? 'main' : 'master';
    const data = await fetchJson(
      `https://api.github.com/repos/${owner}/${repo}/git/trees/${alt}?recursive=1`
    );
    return { branch: alt, files: (data.tree || []).filter((t) => t.type === 'blob' && isAudio(t.path)) };
  }
}

function pick(files, rules, maxSize = 480_000, used = new Set()) {
  for (const re of rules) {
    const candidates = files
      .filter((f) => re.test(f.path) && (!f.size || f.size <= maxSize))
      .sort((a, b) => (a.size || 0) - (b.size || 0));
    const fresh = candidates.find((c) => !used.has(c.path));
    if (fresh) return fresh;
    if (candidates[0]) return candidates[0];
  }
  return null;
}

async function downloadFile(owner, repo, branch, remotePath, destPath) {
  const encoded = remotePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${encoded}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'drum-deck-sample-fetcher' } });
  if (!res.ok) throw new Error(`Download failed ${res.status}: ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 400) throw new Error(`Tiny file (${buf.length}b): ${remotePath}`);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return buf.length;
}

async function main() {
  console.log('Querying open-source drum sample repositories...');
  const repos = {
    oramics: await getRepoTree('oramics', 'sampled', 'master'),
    tonejs: await getRepoTree('Tonejs', 'audio', 'master'),
    dirt: await getRepoTree('tidalcycles', 'Dirt-Samples', 'master'),
    boochi: await getRepoTree('Boochi44', 'free-drum-samples', 'main'),
  };

  console.log(
    `Found audio blobs -> oramics:${repos.oramics.files.length} tonejs:${repos.tonejs.files.length} dirt:${repos.dirt.files.length} boochi:${repos.boochi.files.length}`
  );

  // Curated mapping for 6 radically distinct real-sample 12-voice kits
  const kitPlans = {
    acoustic_maple: [
      ['kick', 'tonejs', [/acoustic-kit\/kick/i]],
      ['snare', 'tonejs', [/acoustic-kit\/snare/i]],
      ['rimshot', 'dirt', [/rm\/RIMA|rim\//i, /808\/.*RS/i]],
      ['clap', 'dirt', [/realclaps\//i, /cp\//i]],
      ['hihat_closed', 'tonejs', [/acoustic-kit\/hihat/i]],
      ['hihat_open', 'oramics', [/avl-drumkits.*Open|TR-909.*hihat-open/i, /openhat/i]],
      ['hihat_pedal', 'dirt', [/gretsch\/010_foothat/i, /hh27\/00[3-5]/i]],
      ['tom_high', 'tonejs', [/acoustic-kit\/tom1/i]],
      ['tom_mid', 'tonejs', [/acoustic-kit\/tom2/i]],
      ['tom_floor', 'tonejs', [/acoustic-kit\/tom3/i]],
      ['crash', 'oramics', [/avl-drumkits.*Crash(?!.*Choke)/i, /crash/i]],
      ['ride', 'dirt', [/auto\/001_break-ride|ride/i]],
    ],
    tr808_hiphop: [
      ['kick', 'dirt', [/808bd\/BD0050|808bd\/BD0025|808bd\/BD0075/i, /808bd\//i]],
      ['snare', 'dirt', [/808sd\/SD0050|808sd\/SD0025|808sd\//i]],
      ['rimshot', 'dirt', [/808\/.*RS|rim\//i, /rm\//i]],
      ['clap', 'dirt', [/cp\/HANDCLP|cp\//i]],
      ['hihat_closed', 'dirt', [/808hc\/CH/i, /808hc\//i]],
      ['hihat_open', 'dirt', [/808oh\/OH50|808oh\/OH25|808oh\//i]],
      ['hihat_pedal', 'dirt', [/808hc\/CH/i, /808\/.*CH|hh\//i]],
      ['tom_high', 'dirt', [/808ht\/HT50|808ht\//i]],
      ['tom_mid', 'dirt', [/808mt\/MT50|808mt\//i]],
      ['tom_floor', 'dirt', [/808lt\/LT50|808lt\//i]],
      ['crash', 'dirt', [/808cy\/CY50|808cy\/CY25|808cy\//i]],
      ['ride', 'dirt', [/808\/.*MA|808\/.*CB|808cy\/CY00/i]],
    ],
    tr909_house: [
      ['kick', 'oramics', [/TR-909.*kick(?!-short)/i, /TR-909.*bd/i, /TR-909.*kick/i]],
      ['snare', 'oramics', [/TR-909.*snare/i, /TR-909.*sd/i]],
      ['rimshot', 'oramics', [/TR-909.*rim/i, /LM-2.*rim/i, /CR-78.*rim/i]],
      ['clap', 'oramics', [/TR-909.*clap|LM-2.*clap/i]],
      ['hihat_closed', 'oramics', [/TR-909.*hihat-closed|TR-909.*hhc/i]],
      ['hihat_open', 'oramics', [/TR-909.*hihat-open|TR-909.*hho/i]],
      ['hihat_pedal', 'oramics', [/TR-909.*hihat-closed|TR-909.*hh/i]],
      ['tom_high', 'oramics', [/TR-909.*tom-h/i, /LM-2.*tom.*h/i]],
      ['tom_mid', 'oramics', [/TR-909.*tom-m|TR-909.*tom-l/i, /LM-2.*tom/i]],
      ['tom_floor', 'oramics', [/TR-909.*tom-l/i, /LM-2.*tom.*l/i]],
      ['crash', 'oramics', [/TR-909.*crash/i, /LM-2.*crash/i]],
      ['ride', 'oramics', [/TR-909.*ride/i, /LM-2.*ride/i]],
    ],
    lofi_vinyl: [
      ['kick', 'boochi', [/kick/i]],
      ['snare', 'boochi', [/snare/i]],
      ['rimshot', 'boochi', [/rim|perc|wood|stick/i]],
      ['clap', 'boochi', [/clap|snap/i]],
      ['hihat_closed', 'boochi', [/closed|chh|hi.?hat.*(?!open)/i, /hat/i]],
      ['hihat_open', 'boochi', [/open|ohh/i, /hat/i]],
      ['hihat_pedal', 'boochi', [/closed|hat|shaker/i]],
      ['tom_high', 'boochi', [/tom|perc/i]],
      ['tom_mid', 'boochi', [/tom|perc/i]],
      ['tom_floor', 'boochi', [/tom|perc|kick/i]],
      ['crash', 'boochi', [/crash|cymbal|ride/i]],
      ['ride', 'boochi', [/ride|cymbal|crash/i]],
    ],
    arena_rock: [
      ['kick', 'oramics', [/RedZeppelin.*kick|BlackPearl.*kick|LM-2.*kick/i, /kick/i]],
      ['snare', 'oramics', [/RedZeppelin.*snare|BlackPearl.*snare|LM-2.*snare/i]],
      ['rimshot', 'oramics', [/LM-2.*rim|BlackPearl.*rim|RedZeppelin.*rim/i, /rim/i]],
      ['clap', 'oramics', [/LM-2.*clap|clap/i]],
      ['hihat_closed', 'oramics', [/RedZeppelin.*hat.*closed|BlackPearl.*hat.*closed|LM-2.*hat/i]],
      ['hihat_open', 'oramics', [/RedZeppelin.*hat.*open|BlackPearl.*hat.*open|open/i]],
      ['hihat_pedal', 'oramics', [/BlackPearl.*pedal|RedZeppelin.*pedal|hat/i]],
      ['tom_high', 'oramics', [/RedZeppelin.*tom.*1|BlackPearl.*tom.*1|LM-2.*tomh|tom.*h/i]],
      ['tom_mid', 'oramics', [/RedZeppelin.*tom.*2|BlackPearl.*tom.*2|LM-2.*tomm|tom.*m/i]],
      ['tom_floor', 'oramics', [/RedZeppelin.*floor|BlackPearl.*floor|LM-2.*toml|tom.*l/i]],
      ['crash', 'oramics', [/avl-drumkits.*Crash(?!.*Choke)|RedZeppelin.*crash|BlackPearl.*crash|LM-2.*crash/i]],
      ['ride', 'oramics', [/avl-drumkits.*Ride|RedZeppelin.*ride|BlackPearl.*ride|TR-505.*ride/i]],
    ],
    afrobeats_perc: [
      ['kick', 'dirt', [/bd\/BT3AAD0|bd\/BT0A0D0/i]],
      ['snare', 'dirt', [/east\/.*snare|east\/.*taiko/i, /sd\//i]],
      ['rimshot', 'dirt', [/tabla\/009_hi_hit1|rm\//i]],
      ['clap', 'dirt', [/realclaps\/2|cp\/HANDCLPA/i]],
      ['hihat_closed', 'dirt', [/808hc\/HC10|808\/CH/i]],
      ['hihat_open', 'dirt', [/808oh\/OH10|808oh\/OH25/i]],
      ['hihat_pedal', 'tonejs', [/CR78\/hihat/i]],
      ['tom_high', 'dirt', [/east\/000_nipon_wood_block|tabla\/009/i]],
      ['tom_mid', 'dirt', [/tabla\/024_lower6_hit|tabla\//i]],
      ['tom_floor', 'dirt', [/east\/007_taiko_2|east\//i]],
      ['crash', 'oramics', [/avl-drumkits.*Splash|avl-drumkits.*Crash(?!.*Choke)/i]],
      ['ride', 'dirt', [/auto\/001_break-ride|808\/MA/i]],
    ],
  };

  // Universal crisp fallback rules if a primary repo misses a specific slot
  const universalFallback = {
    kick: [['dirt', [/808bd\//i, /bd\//i]], ['tonejs', [/kick/i]]],
    snare: [['dirt', [/808sd\//i, /sn\//i]], ['tonejs', [/snare/i]]],
    rimshot: [['dirt', [/rm\//i, /rim\//i, /808\/.*RS/i]], ['oramics', [/rim/i]]],
    clap: [['dirt', [/cp\//i, /clap\//i, /realclaps\//i]], ['oramics', [/clap/i]]],
    hihat_closed: [['dirt', [/808hc\//i, /hh\//i]], ['tonejs', [/hihat/i]]],
    hihat_open: [['dirt', [/808oh\//i, /ho\//i]], ['oramics', [/hihat-open/i]]],
    hihat_pedal: [['dirt', [/hh27\//i, /808hc\//i, /hh\//i]], ['tonejs', [/hihat/i]]],
    tom_high: [['dirt', [/808ht\//i, /ht\//i]], ['tonejs', [/tom1/i]]],
    tom_mid: [['dirt', [/808mt\//i, /mt\//i]], ['tonejs', [/tom2/i]]],
    tom_floor: [['dirt', [/808lt\//i, /lt\//i]], ['tonejs', [/tom3/i]]],
    crash: [['dirt', [/808cy\//i, /cy\//i, /crash/i]], ['oramics', [/crash/i]]],
    ride: [['dirt', [/ride/i, /808cy\//i, /metal\//i]], ['oramics', [/ride/i]]],
  };

  const manifest = { generatedAt: new Date().toISOString(), kits: {} };
  let totalBytes = 0;
  let totalFiles = 0;

  for (const [kitId, entries] of Object.entries(kitPlans)) {
    manifest.kits[kitId] = {};
    const usedInKit = new Set();

    // Deduplicate voices keeping the LAST override if a voice appeared twice (wait: keep FIRST successful!)
    for (const [voiceId, repoKey, rules] of entries) {
      if (manifest.kits[kitId][voiceId]) continue;
      const repo = repos[repoKey];
      let chosen = repo ? pick(repo.files, rules, 480_000, usedInKit) : null;
      let chosenRepoKey = repoKey;
      let chosenRepo = repo;

      if (!chosen) {
        for (const [fbKey, fbRules] of universalFallback[voiceId] || []) {
          const fbRepo = repos[fbKey];
          const fbPick = fbRepo ? pick(fbRepo.files, fbRules, 480_000, usedInKit) : null;
          if (fbPick) {
            chosen = fbPick;
            chosenRepoKey = fbKey;
            chosenRepo = fbRepo;
            break;
          }
        }
      }

      if (!chosen) {
        console.warn(`  [MISS] ${kitId}/${voiceId}`);
        continue;
      }

      usedInKit.add(chosen.path);
      const ext = path.extname(chosen.path).toLowerCase() || '.wav';
      const relOut = `samples/${kitId}/${voiceId}${ext}`;
      const absOut = path.join(OUT_DIR, kitId, `${voiceId}${ext}`);
      try {
        const bytes = await downloadFile(
          chosenRepoKey === 'oramics'
            ? 'oramics'
            : chosenRepoKey === 'tonejs'
              ? 'Tonejs'
              : chosenRepoKey === 'boochi'
                ? 'Boochi44'
                : 'tidalcycles',
          chosenRepoKey === 'oramics'
            ? 'sampled'
            : chosenRepoKey === 'tonejs'
              ? 'audio'
              : chosenRepoKey === 'boochi'
                ? 'free-drum-samples'
                : 'Dirt-Samples',
          chosenRepo.branch,
          chosen.path,
          absOut
        );
        manifest.kits[kitId][voiceId] = `./${relOut}`;
        totalBytes += bytes;
        totalFiles++;
        console.log(`  [OK] ${kitId}/${voiceId}${ext} (${Math.round(bytes / 1024)}KB) <- ${chosenRepoKey}:${chosen.path}`);
      } catch (err) {
        console.warn(`  [ERR] ${kitId}/${voiceId}: ${err.message}`);
      }
    }
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(
    path.join(OUT_DIR, 'CREDITS.md'),
    `# Drum Sample Credits\n\nReal studio-recorded one-shot drum samples bundled in \`public/samples/\` were sourced from permissive open-source collections:\n\n- **oramics/sampled** (TR-909 Detroit, LinnDrum LM-2, AVL Drumkits) — Open-source web audio sample archive\n- **Boochi44/free-drum-samples** (Soulful Vintage kit) — CC0 1.0 Public Domain\n- **Tonejs/audio** (acoustic-kit, CR78, Bongos) — MIT / Tone.js example audio\n- **tidalcycles/Dirt-Samples** (808, Gretsch, hand percussion, cymbals, claps) — Community open-source drum library\n`
  );

  console.log(`\nDone! Downloaded ${totalFiles} real drum samples (${(totalBytes / (1024 * 1024)).toFixed(2)} MB total).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
