// Shared simulation constants — 20× internal world scale
// Real 5 cm hatchling = 1.0 engine unit. Gravity scales 20× to 196.2 u/s².

export const SCALE = 20;
export const GRAVITY = 196.2;
export const TICK_RATE = 30;
export const TICK_DT = 1 / TICK_RATE;
export const MAX_REWIND_MS = 150;
export const HISTORY_TICKS = 9; // ~300 ms ring buffer at 30 Hz
export const PROTOCOL_VERSION = '1.1.0';

// World bounds (20× scale: 70 m wide beach × 53 m run from dunes to deep drop-off)
export const WORLD = {
  MIN_X: -700,
  MAX_X: 700,
  MIN_Z: -500,
  MAX_Z: 880,
  NEST_Z: -385,
  DRY_END_Z: 100,
  WET_END_Z: 270,
  SURF_START_Z: 170,
  EXTRACTION_Z: 680,
  SARGASSUM_Z: 695,
};

export const ROLES = {
  TURTLE: 'turtle',
  SEAGULL: 'seagull',
  CRAB: 'crab',
  RACCOON: 'raccoon',
  SHARK: 'shark',
  RANDOM: 'random',
};

export const PREDATOR_ROLES = [
  ROLES.SEAGULL,
  ROLES.CRAB,
  ROLES.RACCOON,
  ROLES.SHARK,
];

export const MODES = {
  CLASSIC: 'classic',
  TURNCOAT: 'turncoat',
  COOP: 'coop',
};

export const SWARM_SIZES = [250, 800, 1500];

// Turtle states (packed into 4 bits in network updates)
export const TURTLE_STATE = {
  EGG: 0,
  CRAWL: 1,
  PAUSE: 2,
  SPRINT: 3,
  TUCK: 4,
  FLIPPED: 5,
  CLIMB: 6,
  SWIM: 7,
  DIVE: 8,
  CARRIED: 9,
  ESCAPED: 10,
  DEAD: 11,
  PANIC: 12,
};

// Balance & biomechanics tuning constants
export const BALANCE = {
  BELLY_MAX_PIPS: 3,
  AI_EAT_LOCK_SEC: 2.2,
  STUFFED_STALL_SEC: 5.5,
  CHOKE_WINDOW_SEC: 15,
  CHOKE_STALL_SEC: 1.8,
  PREDATOR_ENTRY_DELAY_SEC: 4,
  MATCH_DURATION_SEC: 165,
  SURVIVAL_QUOTA_RATIO: 0.3,
  GRAB_IMMUNITY_SEC: 1.35,
  SELF_RIGHT_SOLO_SEC: 3.1,
  FRIEND_FLIP_SEC: 0.8,
  LIVE_CARRY_SEC: 3.0,
  HATCH_TAPS: 5,
  CARRY_STRUGGLE_TAPS: 11,
  CARRY_CLAMP_CD_SEC: 0.85,
  AFK_AUTOPILOT_SEC: 16,
  AFK_PREDATOR_SEC: 20,
  DISCONNECT_GRACE_SEC: 20,
  NEST_COLLAPSE_SEC: 16,
  KELP_CAMP_FLUSH_SEC: 14,
  FACECAMP_RANGE: 60, // 3 m at 20×
  FACECAMP_TIME_SEC: 3.5,
  LATE_JOIN_SEC: 30,
  SURF_SWAP_Z: 105,

  // Organic hatchling locomotion (paced for a tense ~75–115s 4-Act coastal survival gauntlet)
  TURTLE_CRAWL_SPEED: 12.6,
  TURTLE_SPRINT_MULT: 1.48,
  TURTLE_WET_MULT: 1.22,
  TURTLE_SURF_MULT: 1.72,
  TURTLE_DIVE_MULT: 1.32,
  TURTLE_SEAWEED_MULT: 0.78,
  TURTLE_TURN_RATE: 3.6,
  TURTLE_ACCEL_DRY: 42.0,
  TURTLE_DRAG_DRY: 7.4,
  TURTLE_ACCEL_WET: 48.0,
  TURTLE_DRAG_WET: 5.6,
  TURTLE_ACCEL_SURF: 44.0,
  TURTLE_DRAG_SURF: 2.8,
  TURTLE_STAMINA_EXHAUST_THRESH: 22,
  MAX_DIVE_SEC: 5.5,

  VOICE_WHISPER_RADIUS: 100, // 5 m at 20×
  VOICE_TALK_RADIUS: 260,    // 13 m at 20×
  VOICE_SHOUT_RADIUS: 560,   // 28 m at 20×
  SURF_MASK_RADIUS: 340,     // 17 m
  ROLLING_SLICE_PER_TICK: 130,
};

// Asymmetric per-predator Live-Carry Tug-of-War profiles
export const CARRY_PROFILES = {
  seagull: {
    durSec: 3.8,
    tapsToEscape: 7,
    clampKnockback: 0.14,
    clampTimeCut: 0.25,
    aiEscapeRate: 0.32,
  },
  crab: {
    durSec: 3.2,
    tapsToEscape: 9,
    clampKnockback: 0.16,
    clampTimeCut: 0.28,
    aiEscapeRate: 0.25,
  },
  raccoon: {
    durSec: 2.8,
    tapsToEscape: 11,
    clampKnockback: 0.18,
    clampTimeCut: 0.30,
    aiEscapeRate: 0.20,
  },
  shark: {
    durSec: 2.2,
    tapsToEscape: 13,
    clampKnockback: 0.16,
    clampTimeCut: 0.32,
    aiEscapeRate: 0.16,
  },
};

// 4-Chirp Wheel (Tap = Whisper, Hold = Loud Shout/Bait)
export const CHIRPS = [
  { id: 1, key: '1', label: 'Sky Danger', short: 'GULL', icon: 'bird', pitch: 1120 },
  { id: 2, key: '2', label: 'Ground / Surf', short: 'CLAW', icon: 'crab', pitch: 660 },
  { id: 3, key: '3', label: 'Flip Me!', short: 'FLIP', icon: 'flip', pitch: 880 },
  { id: 4, key: '4', label: 'Follow / Go!', short: 'GO', icon: 'wave', pitch: 520 },
];

// 3 Radically Distinct Real-World Nesting Beach Biomes
export const BIOMES = {
  florida_moonlight: {
    id: 'florida_moonlight',
    name: 'Florida Moonlight',
    subtitle: 'Midnight Atlantic surf · sugar-quartz sand · bioluminescent swell & coastal lighthouse',
    timeLabel: '01:40 AM',
    species: 'Loggerhead',
    wildlife: ['Laughing Gull', 'Ghost Crab', 'Raccoon', 'Blacktip Reef Shark'],
    celestialType: 'moon',
    starStrength: 1.0,
    bioStrength: 1.0,
    skyTop: 0x030916,
    skyMid: 0x0a1c38,
    skyHorizon: 0x1a385c,
    fogColor: 0x0b1c32,
    fogDensity: 0.00074,
    moonColor: 0xcce2ff,
    moonIntensity: 2.55,
    moonDir: [0.18, 0.34, 0.92],
    hemiSky: 0x4b74a3,
    hemiGround: 0x352e25,
    hemiIntensity: 1.05,
    sandDry: '#dfd0b4',
    sandWet: '#584c3e',
    waterDeep: '#041528',
    waterShallow: '#165e6d',
    foamColor: '#ebf5ff',
    mistColor: 0xc2ddf5,
    lanternColor: 0xff9a3c,
    ambientLift: 0.14,
    hasSeaLion: false,
    hasResortGlow: true,
    seaLionSpecies: 'Hawaiian Monk Seal (Visitor)',
  },
  costa_rica_dawn: {
    id: 'costa_rica_dawn',
    name: 'Costa Rica Arribada',
    subtitle: 'Golden tropical sunrise · mirror-black volcanic sand · rainforest palms & emerald Pacific',
    timeLabel: '05:25 AM',
    species: 'Olive Ridley',
    wildlife: ['Frigatebird', 'Ghost Crab', 'White-Nosed Coati', 'Reef Shark'],
    celestialType: 'sunrise',
    starStrength: 0.18,
    bioStrength: 0.12,
    skyTop: 0x1a2d5a,
    skyMid: 0xb85654,
    skyHorizon: 0xffa652,
    fogColor: 0x5c3e44,
    fogDensity: 0.00066,
    moonColor: 0xffca7a,
    moonIntensity: 3.15,
    moonDir: [0.40, 0.18, 0.90],
    hemiSky: 0xc98b78,
    hemiGround: 0x2b241e,
    hemiIntensity: 1.22,
    sandDry: '#544a44',
    sandWet: '#1a1614',
    waterDeep: '#09323a',
    waterShallow: '#279b86',
    foamColor: '#ffecd6',
    mistColor: 0xf7caa0,
    lanternColor: 0xffb347,
    ambientLift: 0.17,
    hasSeaLion: false,
    hasResortGlow: false,
    seaLionSpecies: 'Sleeping Monk Seal',
  },
  galapagos_dusk: {
    id: 'galapagos_dusk',
    name: 'Galápagos Cove',
    subtitle: 'Crimson-violet volcanic sunset · ochre volcanic sand · obsidian basalt sea-stacks',
    timeLabel: '06:48 PM',
    species: 'Galápagos Green',
    wildlife: ['Frigatebird', 'Sally Lightfoot Crab', 'Raccoon / Rat', 'Blacktip Reef Shark', 'Galápagos Sea Lion'],
    celestialType: 'sunset',
    starStrength: 0.55,
    bioStrength: 0.55,
    skyTop: 0x160d2e,
    skyMid: 0x6b2f58,
    skyHorizon: 0xd9605a,
    fogColor: 0x352236,
    fogDensity: 0.00070,
    moonColor: 0xf7c29e,
    moonIntensity: 2.65,
    moonDir: [-0.36, 0.17, 0.92],
    hemiSky: 0x92718f,
    hemiGround: 0x382d26,
    hemiIntensity: 1.12,
    sandDry: '#917f6d',
    sandWet: '#322924',
    waterDeep: '#0d1a38',
    waterShallow: '#2d6386',
    foamColor: '#f2e0d8',
    mistColor: 0xd6a5b5,
    lanternColor: 0xff8a3d,
    ambientLift: 0.15,
    hasSeaLion: true,
    hasResortGlow: false,
    seaLionSpecies: 'Galápagos Sea Lion',
  },
};

export const BIOME_LIST = Object.values(BIOMES);

export const FIELD_GUIDE_ANIMALS = [
  {
    id: 'turtle',
    name: 'Sea Turtle Hatchling',
    latin: 'Caretta caretta / Lepidochelys olivacea',
    zone: 'Nest → Dry Sand → Surf → Sargassum',
    summary: 'Roughly 1 in 1,000 hatchlings survive to adulthood. Emerging together at night in a synchronized boil overwhelms predators by sheer numbers.',
    controls: 'Match swarm rhythm with F to blend in, Sprint with Shift near two turtles to save stamina, Hunker/Tuck with C (deflects gull dives & anchors against waves), Flip friends with E, Dive under breakers with Space. Mash Space/A-D to wriggle free if grabbed!',
  },
  {
    id: 'seagull',
    name: 'Laughing Gull / Frigatebird',
    latin: 'Leucophaeus atricilla',
    zone: 'Sky & Open Sand',
    summary: 'Patrols the moonlit horizon looking for moving silhouettes breaking formation. Diving too often or eating decoys fills the crop fast.',
    controls: 'Steer glide with WASD/Mouse or Phone Gyro. Climb high with Space, hold LMB to fold wings & stoop-dive to the sand, keep holding to auto-snatch or click when low. Press Q / RMB to Screech & scatter AI.',
  },
  {
    id: 'crab',
    name: 'Atlantic Ghost Crab',
    latin: 'Ocypode quadrata',
    zone: 'Dunes, Burrow Mounds & Wet Swash',
    summary: 'Translucent, razor-fast ambush predator hiding in deep sand burrows. Feels footsteps and voice vibrations travelling through sand.',
    controls: 'Scuttle at speed with WASD + Shift sprint. Press Q / RMB to burrow underground and sense footsteps & voice ripples. LMB to lunge-grab. Burrow for 1.25s for extra reach.',
  },
  {
    id: 'raccoon',
    name: 'Coastal Raccoon / Coati',
    latin: 'Procyon lotor / Nasua narica',
    zone: 'Upper Dunes & Debris Line',
    summary: 'Acute nocturnal hunter patrolling driftwood and seaweed cover. Can flip debris to flush hiding hatchlings and switch on beach lanterns.',
    controls: 'Press Q / RMB to pulse Keen Hearing & highlight noisy voices. Press E near seaweed, driftwood, or lanterns to flush cover or disorient the herd. Flushing cover gives 2.5s of extra speed. LMB to pounce.',
  },
  {
    id: 'shark',
    name: 'Blacktip Reef Shark',
    latin: 'Carcharhinus melanopterus',
    zone: 'Breaking Surf & Shallows',
    summary: 'Cruises just behind the shorebreak waiting for frantic hatchlings entering the water. Unlocked mid-match once the herd hits the wet zone.',
    controls: 'Ride wave crests for bonus speed. Press Q / RMB for Electro-Sense pinging thrashing swimmers. LMB to lunge, or hold Space first to breach — avoid stranding on dry sand.',
  },
  {
    id: 'sealion',
    name: 'Galápagos Sea Lion / Monk Seal',
    latin: 'Zalophus wollebaeki / Neomonachus schauinslandi',
    zone: 'Wet Shoreline (Neutral Giant)',
    summary: 'Monk Seals & Galápagos Sea Lions literally sleep right beside nesting turtles. They ignore hatchlings — unless woken by shouts or bumps.',
    controls: 'Neutral AI giant: chirping loudly or bumping into it wakes its thunderous bark, scaring away overhead gulls and startling nearby predators.',
  },
];

export const ACTS = [
  { id: 1, name: 'THE BOIL', startSec: 0, endSec: 24, hint: 'Break free & blend into the hatchling boil.' },
  { id: 2, name: 'THE GAUNTLET', startSec: 24, endSec: 65, hint: 'Watch gull shadows, crab burrows & beach lanterns.' },
  { id: 3, name: 'THE SWASH', startSec: 65, endSec: 105, hint: 'Ride receding waves! Tuck or dive under breakers.' },
  { id: 4, name: 'SHARK FRENZY', startSec: 105, endSec: 165, hint: 'Blacktip sharks prowl the surf — reach the Sargassum raft!' },
];
