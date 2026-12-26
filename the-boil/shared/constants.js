// Shared simulation constants — 20× internal world scale
// Real 5 cm hatchling = 1.0 engine unit. Gravity scales 20× to 196.2 u/s².

export const SCALE = 20;
export const GRAVITY = 196.2;
export const TICK_RATE = 30;
export const TICK_DT = 1 / TICK_RATE;
export const MAX_REWIND_MS = 150;
export const HISTORY_TICKS = 9; // ~300 ms ring buffer at 30 Hz
export const PROTOCOL_VERSION = '1.0.0';

// World bounds (20× scale: 70 m wide beach × 53 m run from dunes to deep drop-off)
export const WORLD = {
  MIN_X: -700,
  MAX_X: 700,
  MIN_Z: -500,
  MAX_Z: 560,
  NEST_Z: -385,
  DRY_END_Z: 100,
  WET_END_Z: 270,
  SURF_START_Z: 170,
  EXTRACTION_Z: 500,
  SARGASSUM_Z: 515,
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

// Balance tuning constants
export const BALANCE = {
  BELLY_MAX_PIPS: 3,
  AI_EAT_LOCK_SEC: 2.5,
  STUFFED_STALL_SEC: 6.5,
  CHOKE_WINDOW_SEC: 15,
  CHOKE_STALL_SEC: 2.2,
  PREDATOR_ENTRY_DELAY_SEC: 8,
  MATCH_DURATION_SEC: 210,
  SURVIVAL_QUOTA_RATIO: 0.3,
  GRAB_IMMUNITY_SEC: 2.5,
  SELF_RIGHT_SOLO_SEC: 4.8,
  FRIEND_FLIP_SEC: 0.8,
  LIVE_CARRY_SEC: 3.5,
  AFK_AUTOPILOT_SEC: 15,
  AFK_PREDATOR_SEC: 20,
  DISCONNECT_GRACE_SEC: 20,
  NEST_COLLAPSE_SEC: 18,
  KELP_CAMP_FLUSH_SEC: 14,
  FACECAMP_RANGE: 60, // 3 m at 20×
  FACECAMP_TIME_SEC: 4.0,
  LATE_JOIN_SEC: 30,
  SURF_SWAP_Z: 120,
  TURTLE_CRAWL_SPEED: 22.0, // scaled feel-good pace (compressed 3.5 min run)
  TURTLE_SPRINT_MULT: 1.58,
  TURTLE_WET_MULT: 1.28,
  TURTLE_SURF_MULT: 2.05,
  TURTLE_TURN_RATE: 3.2,
  MAX_DIVE_SEC: 2.8,
  VOICE_WHISPER_RADIUS: 100, // 5 m at 20×
  VOICE_TALK_RADIUS: 260,    // 13 m at 20×
  VOICE_SHOUT_RADIUS: 560,   // 28 m at 20×
  SURF_MASK_RADIUS: 340,     // 17 m
  ROLLING_SLICE_PER_TICK: 90,
};

// 4-Chirp Wheel (Tap = Whisper, Hold = Loud Shout/Bait)
export const CHIRPS = [
  { id: 1, key: '1', label: 'Sky Danger', short: 'GULL', icon: 'bird', pitch: 1120 },
  { id: 2, key: '2', label: 'Ground / Surf', short: 'CLAW', icon: 'crab', pitch: 660 },
  { id: 3, key: '3', label: 'Flip Me!', short: 'FLIP', icon: 'flip', pitch: 880 },
  { id: 4, key: '4', label: 'Follow / Go!', short: 'GO', icon: 'wave', pitch: 520 },
];

// 3 Real-World Nesting Beach Biomes
export const BIOMES = {
  florida_moonlight: {
    id: 'florida_moonlight',
    name: 'Florida Moonlight',
    subtitle: 'Midnight Atlantic surf · loggerhead boil · resort phototaxis',
    timeLabel: '01:40 AM',
    species: 'Loggerhead',
    wildlife: ['Laughing Gull', 'Ghost Crab', 'Raccoon', 'Blacktip Reef Shark'],
    skyTop: 0x040b16,
    skyHorizon: 0x162942,
    fogColor: 0x0c192b,
    fogDensity: 0.00092,
    moonColor: 0xaec8f0,
    moonIntensity: 2.1,
    moonDir: [0.18, 0.36, 0.91],
    hemiSky: 0x3b587d,
    hemiGround: 0x26211b,
    hemiIntensity: 0.95,
    sandDry: '#b8a98e',
    sandWet: '#4e4539',
    waterDeep: '#091f2f',
    waterShallow: '#1f5e64',
    foamColor: '#e8eff7',
    lanternColor: 0xff9a3c,
    ambientLift: 0.12,
    hasSeaLion: false,
    hasResortGlow: true,
    seaLionSpecies: 'Hawaiian Monk Seal (Visitor)',
  },
  costa_rica_dawn: {
    id: 'costa_rica_dawn',
    name: 'Costa Rica Arribada',
    subtitle: 'Pre-dawn volcanic sand · Olive Ridley mass hatch · frigatebirds',
    timeLabel: '05:12 AM',
    species: 'Olive Ridley',
    wildlife: ['Frigatebird', 'Ghost Crab', 'White-Nosed Coati', 'Reef Shark'],
    skyTop: 0x132038,
    skyHorizon: 0xc2774c,
    fogColor: 0x2c2a36,
    fogDensity: 0.00084,
    moonColor: 0xf6b984,
    moonIntensity: 2.35,
    moonDir: [0.36, 0.34, 0.87],
    hemiSky: 0x8b6c7a,
    hemiGround: 0x2a2422,
    hemiIntensity: 1.0,
    sandDry: '#6c6259',
    sandWet: '#2b2522',
    waterDeep: '#102433',
    waterShallow: '#2b6a69',
    foamColor: '#f2e4d5',
    lanternColor: 0xffa64a,
    ambientLift: 0.15,
    hasSeaLion: false,
    hasResortGlow: false,
    seaLionSpecies: 'Sleeping Monk Seal',
  },
  galapagos_dusk: {
    id: 'galapagos_dusk',
    name: 'Galápagos Cove',
    subtitle: 'Twilight lava shoreline · green sea turtles · snoozing sea lions',
    timeLabel: '06:48 PM',
    species: 'Galápagos Green',
    wildlife: ['Frigatebird', 'Sally Lightfoot Crab', 'Raccoon / Rat', 'Blacktip Reef Shark', 'Galápagos Sea Lion'],
    skyTop: 0x0b162a,
    skyHorizon: 0x6f5866,
    fogColor: 0x1c2030,
    fogDensity: 0.00088,
    moonColor: 0xe8cfb8,
    moonIntensity: 2.2,
    moonDir: [-0.26, 0.35, 0.90],
    hemiSky: 0x6c6d8b,
    hemiGround: 0x2c221d,
    hemiIntensity: 0.98,
    sandDry: '#9a846b',
    sandWet: '#3e3329',
    waterDeep: '#0c2330',
    waterShallow: '#24666c',
    foamColor: '#eadfd4',
    lanternColor: 0xff8f33,
    ambientLift: 0.14,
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
    controls: 'Match AI rhythm with F to blend in, Sprint with Shift (risky plumes), Tuck with C, Flip friends with E, Dive underwater with Space.',
  },
  {
    id: 'seagull',
    name: 'Laughing Gull / Frigatebird',
    latin: 'Leucophaeus atricilla',
    zone: 'Sky & Open Sand',
    summary: 'Patrols the moonlit horizon looking for moving silhouettes breaking formation. Diving too often or eating decoys fills the crop fast.',
    controls: 'Steer glide with WASD/Mouse or Phone Gyro. Climb high and press LMB/Space for a locked kinetic dive. Press Q to Screech & scatter AI.',
  },
  {
    id: 'crab',
    name: 'Atlantic Ghost Crab',
    latin: 'Ocypode quadrata',
    zone: 'Dunes, Burrow Mounds & Wet Swash',
    summary: 'Translucent, razor-fast ambush predator hiding in deep sand burrows. Feels footsteps and voice vibrations travelling through sand.',
    controls: 'Scuttle sideways at speed with WASD. Hold Shift to burrow underground and listen for loud mic ripples. LMB to lunge-grab.',
  },
  {
    id: 'raccoon',
    name: 'Coastal Raccoon / Coati',
    latin: 'Procyon lotor / Nasua narica',
    zone: 'Upper Dunes & Debris Line',
    summary: 'Acute nocturnal hunter patrolling driftwood and seaweed cover. Can flip debris to flush hiding hatchlings and knock on lanterns.',
    controls: 'Use RMB/Q to pulse Keen Hearing & highlight noisy voices. Press E near driftwood/kelp/lanterns to flush or disorient the herd.',
  },
  {
    id: 'shark',
    name: 'Blacktip Reef Shark',
    latin: 'Carcharhinus melanopterus',
    zone: 'Breaking Surf & Shallows',
    summary: 'Cruises just behind the shorebreak waiting for frantic hatchlings entering the water. Unlocked mid-match once the herd hits the wet zone.',
    controls: 'Ride wave crests for speed. Press Q for Electro-Sense pinging thrashing swimmers. LMB to burst lunge—avoid stranding on dry sand.',
  },
  {
    id: 'sealion',
    name: 'Galápagos Sea Lion / Monk Seal',
    latin: 'Zalophus wollebaeki / Neomonachus schauinslandi',
    zone: 'Wet Shoreline (Neutral Giant)',
    summary: 'True arctic seals avoid nesting beaches, yet Monk Seals & Galápagos Sea Lions literally sleep right beside nesting turtles! They ignore hatchlings—unless woken.',
    controls: 'Neutral AI giant: shouting nearby or bumping wakes it up to bark (scaring away overhead gulls!) and splash waves into the surf.',
  },
];

export const ACTS = [
  { id: 1, name: 'THE BOIL', startSec: 0, endSec: 45, hint: 'Hatch together and blend into the swarm.' },
  { id: 2, name: 'THE GAUNTLET', startSec: 45, endSec: 120, hint: 'Dawn heat creeps seaward. Beware footprints & beach lanterns.' },
  { id: 3, name: 'THE SWASH', startSec: 120, endSec: 170, hint: 'Ride receding waves! Reef sharks patrol the foam.' },
  { id: 4, name: 'SWIMMING FRENZY', startSec: 170, endSec: 210, hint: 'Dive under breakers and reach the Sargassum raft!' },
];
