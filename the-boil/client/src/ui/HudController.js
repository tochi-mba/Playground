import { Vector3 } from 'three';
import { ACTS, BALANCE, ROLES, TURTLE_STATE, WORLD } from '@shared/constants.js';
import { getBeachHeight, getWaterHeight, isInsideKelpBed } from '@shared/terrain.js';
import { escapeHtml } from './LobbyController.js';

const $ = (id) => document.getElementById(id);

/**
 * Pure helper matching server/GameSim.js Raccoon interactable proximity checks.
 * Returns { kind: 'seaweed'|'driftwood'|'lantern', label: string } or null.
 */
export function findNearestRaccoonInteractable(actor, layout, envSync = null) {
  if (!actor || !layout || actor.role !== ROLES.RACCOON || actor.dead) return null;
  for (let i = 0; i < (layout.seaweeds?.length || 0); i++) {
    const sw = layout.seaweeds[i];
    const scattered = envSync?.scatteredSeaweeds ? Boolean(envSync.scatteredSeaweeds[i]) : sw.scatteredTimer > 0;
    if (!scattered && Math.hypot(sw.x - actor.x, sw.z - actor.z) < sw.radius + 32) {
      return { kind: 'seaweed', label: '[E] FLUSH SEAWEED COVER' };
    }
  }
  for (let i = 0; i < (layout.driftwoods?.length || 0); i++) {
    const d = layout.driftwoods[i];
    if (Math.hypot(d.x - actor.x, d.z - actor.z) < d.len * 0.55 + 26) {
      return { kind: 'driftwood', label: '[E] FLIP DRIFTWOOD LOG' };
    }
  }
  for (let i = 0; i < (layout.lanterns?.length || 0); i++) {
    const L = layout.lanterns[i];
    if (Math.hypot(L.x - actor.x, L.z - actor.z) < 52) {
      const isLit = Boolean(L.active);
      return { kind: 'lantern', label: isLit ? '[E] EXTINGUISH BEACH LANTERN' : '[E] IGNITE LANTERN TRAP' };
    }
  }
  return null;
}

/**
 * Manages in-game HUD bars, role-specific predator telemetry, contextual prompts,
 * pooled Visual Sound Radar, closed captions, touch button labels, and end-screen awards.
 */
export class HudController {
  constructor(app) {
    this.app = app;
    this.showSoundRadar = true;
    this.legendVisible = true;
    this.hudAliveText = '';
    this._captionTimer = 0;
    this._calloutTimer = 0;
    this._bannerTimer = 0;
    this._radarEntries = [];
    this._radarPool = [];
    this.tags = new Map();
    this.tagPoint = new Vector3();
    this.viewpoints = [];
  }

  syncViewpoints(players = []) {
    const picker = $('watch-player');
    const selected = picker.value;
    if (players.length !== this.viewpoints.length || players.some((p, i) => {
      const prev = this.viewpoints[i];
      return prev.id !== p.id || prev.name !== p.name || prev.role !== p.role;
    })) {
      picker.replaceChildren(new Option('Beach overview', ''));
      for (const p of players) picker.add(new Option(p.name + ' · ' + p.role, p.id));
      picker.value = players.some(p => p.id === selected) ? selected : '';
    }
    this.viewpoints = players;
    picker.disabled = !players.length;
  }

  watchedPlayer() {
    const id = $('watch-player').value;
    const view = this.viewpoints.find(p => p.id === id);
    if (!view) return null;
    const actors = view.role === ROLES.TURTLE ? this.app.friends : this.app.remotePredators;
    const actor = actors.find(p => p.id === id);
    return actor && { ...actor, ...view };
  }

  updateNameTags(camera) {
    const app = this.app;
    const friends = app.myRole === ROLES.TURTLE ? app.friends : [];
    for (const [id, el] of this.tags) {
      if (!friends.some(f => f.id === id)) {
        el.remove();
        this.tags.delete(id);
      }
    }
    camera.updateMatrixWorld();
    const occupied = [];
    let offscreenIndex = 0;
    for (const f of friends) {
      if (!Number.isFinite(f.x)) continue;
      let el = this.tags.get(f.id);
      if (!el) {
        el = document.createElement('span');
        el.className = 'turtle-tag';
        el.style.borderColor = 'hsl(' + f.trailHue + ', 90%, 65%)';
        el.style.color = 'hsl(' + f.trailHue + ', 95%, 78%)';
        $('turtle-tags').appendChild(el);
        this.tags.set(f.id, el);
      }
      const point = this.tagPoint.set(f.x, f.y + 5, f.z);
      point.applyMatrix4(camera.matrixWorldInverse);
      const behind = point.z >= 0;
      const side = point.x;
      point.applyMatrix4(camera.projectionMatrix);
      const offscreen = behind || Math.abs(point.x) > 0.86 ||
        Math.abs(point.y) > 0.8 || Math.abs(point.z) > 1;
      const direction = Math.abs(side) > 4 ? (side < 0 ? '←' : '→') : behind ? '↶' : point.y < 0 ? '↓' : '↑';
      const name = f.state === TURTLE_STATE.EGG ? f.name + ' · Hatching' : f.name;
      const label = offscreen ? direction + ' ' + name : name;
      if (el.textContent !== label) el.textContent = label;
      el.classList.toggle('offscreen', offscreen);
      if (offscreen) {
        el.style.transform = 'translate(0,' + (offscreenIndex++ * 27) + 'px)';
        continue;
      }
      const x = Math.max(56, Math.min(innerWidth - 56, (1 + point.x) * innerWidth / 2));
      let y = (1 - point.y) * innerHeight / 2;
      while (occupied.some(p => Math.abs(p.x - x) < 112 && Math.abs(p.y - y) < 22)) y -= 26;
      occupied.push({ x, y });
      el.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%, -100%)';
    }
  }

  resetForMatch() {
    this.syncViewpoints();
    $('spectator-bar').classList.add('hidden');
    this._radarEntries = [];
    this._bannerTimer = 0;
    this._captionTimer = 0;
    $('director-banner').classList.add('hidden');
    $('captions-box').classList.add('hidden');
    $('sound-radar').classList.toggle('hidden', !this.showSoundRadar);
    this.syncRoleVisibility();
    this.updateControlsLegend();
  }

  syncRoleVisibility() {
    const isPred = this.app.myRole !== ROLES.TURTLE;
    $('hud-turtle-meters').classList.toggle('hidden', isPred);
    $('hud-pred-meters').classList.toggle('hidden', !isPred);
    // Hide turtle-only chirps and mic alert ring for predators so predator HUD stays razor-clean!
    document.querySelector('.chirp-hints')?.classList.toggle('hidden', isPred);
    document.querySelector('.mic-ring-wrap')?.classList.toggle('hidden', isPred);
  }

  syncTouchVisibility() {
    const app = this.app;
    const showTouch =
      app.screen === 'playing' &&
      app.input.isTouchDevice &&
      !app.myActor?.isSpectating &&
      !(app.myRole === ROLES.TURTLE && app.myActor?.state === TURTLE_STATE.EGG);
    if (!showTouch) app.input.resetTouch?.();
    $('touch-controls').classList.toggle('hidden', !showTouch);
    this._syncTouchRoleButtons();
  }

  _syncTouchRoleButtons() {
    const role = this.app.myRole;
    const isPred = role !== ROLES.TURTLE;
    const blendBtn = $('tbtn-blend');
    const tuckBtn = $('tbtn-tuck');
    const primBtn = $('tbtn-primary');
    const diveBtn = $('tbtn-dive');
    const intBtn = $('tbtn-interact');
    if (!blendBtn || !primBtn) return;

    if (isPred) {
      blendBtn.innerHTML =
        role === ROLES.SEAGULL ? 'SCREECH' : role === ROLES.CRAB ? 'BURROW' : role === ROLES.SHARK ? 'SENSE' : 'EARS';
      tuckBtn.classList.add('hidden');
      primBtn.innerHTML = role === ROLES.SEAGULL ? 'DIVE<br />GRAB' : role === ROLES.SHARK ? 'LUNGE' : 'GRAB';
      diveBtn.innerHTML = role === ROLES.SEAGULL ? 'CLIMB' : role === ROLES.SHARK ? 'DIVE' : 'SPRINT';
      intBtn.textContent = role === ROLES.RACCOON ? 'USE' : 'SWAP';
      intBtn.classList.toggle('hidden', role !== ROLES.RACCOON && !this.app.myActor?.surfSwapReady);
    } else {
      blendBtn.innerHTML = 'CAMO';
      tuckBtn.classList.remove('hidden');
      primBtn.innerHTML = 'SPRINT';
      diveBtn.innerHTML = 'DIVE';
      intBtn.classList.remove('hidden');
      intBtn.innerHTML = 'FLIP';
    }
  }

  showBanner(text, duration = 4.0) {
    const el = $('director-banner');
    const tips = {
      turtle: 'Move left thumb. Sprint near two turtles to save stamina.',
      seagull: 'Hold Dive Grab to auto-snatch. Climb to line up another pass.',
      crab: 'Burrow to sense footsteps. Wait for a longer lunge.',
      raccoon: 'Listen for movement. Flush cover for a speed boost.',
      shark: 'Sense nearby swimmers. Hold Dive and lunge to catch divers.',
    };
    el.textContent = this.app.input.isTouchDevice && text.startsWith('ACT I · THE BOIL —')
      ? tips[this.app.myRole] ?? text : text;
    el.classList.remove('hidden');
    this._bannerTimer = duration;
  }

  showCaption(text) {
    if (!this.showSoundRadar) return;
    const el = $('captions-box');
    el.textContent = this.app.input.isTouchDevice
      ? text.replace(/HOLD SPACE/gi, 'Hold Dive').replace(/PRESS C/gi, 'Tap Tuck')
        .replace(/Mash SPACE/gi, 'Tap repeatedly').replace(/HOLD LMB/gi, 'Hold Dive Grab')
      : text;
    el.classList.remove('hidden');
    this._captionTimer = 2.6;
  }

  showImpactCallout(text, variant = 'gold', dur = 1.05) {
    if (!this.app.sceneMgr?.spiderVerse) return;
    const el = $('impact-callout');
    if (!el) return;
    el.textContent = text;
    el.className = `impact-callout ${variant}`;
    void el.offsetWidth;
    el.classList.add('pop');
    this._calloutTimer = dur;
  }

  pushRadarPing(tx, tz, color) {
    if (!this.app.myActor || !this.showSoundRadar) return;
    this._radarEntries.push({ tx, tz, color, life: 1.75, maxLife: 1.75 });
  }

  toggleLegend() {
    this.legendVisible = !this.legendVisible;
    $('hud-controls-legend')?.classList.toggle('collapsed', !this.legendVisible);
  }

  updateControlsLegend() {
    const app = this.app;
    const el = $('hud-controls-legend');
    const gp = app.input.gamepadType;
    if (gp && gp !== 'none' && !app.input.isTouchDevice) {
      const ps = gp === 'playstation';
      const jump = ps ? '✕' : 'A';
      const back = ps ? '○' : 'B';
      const intB = ps ? '□' : 'X';
      const abB = ps ? '△/L1' : 'Y/LB';
      const spr = ps ? 'R2' : 'RT';
      const camo = ps ? 'L1' : 'LB';
      if (app.myRole === ROLES.TURTLE) {
        el.textContent = `L-Stick Move · R-Stick Look · ${spr} Sprint · ${jump} Dive/Hatch · ${back} Tuck · ${camo} Camo · ${intB} Flip · D-Pad Chirp`;
      } else {
        el.textContent = `L-Stick Move · R-Stick Aim · ${spr} Attack/Dive · ${jump} Climb/Dive · ${abB} Ability · ${intB} Interact`;
      }
      return;
    }
    const tp = app.input.trackpadMode;
    const abKey = tp ? 'F' : 'Q/RMB';
    const intKey = tp ? 'R' : 'E';
    if (app.myRole === ROLES.TURTLE) {
      el.textContent = tp
        ? 'W/S Move · A/D Steer · Q/E Orbit · Shift Sprint · F Camo · C Tuck · Space Dive · H Hide'
        : 'WASD Move · Mouse Look · Shift Sprint · F Camo · C Tuck · E Flip · Space Dive · H Hide';
    } else if (app.myRole === ROLES.SEAGULL) {
      el.textContent = `WASD Glide · Space Climb · Hold LMB Dive & Snatch · ${abKey} Screech · H Hide`;
    } else if (app.myRole === ROLES.CRAB) {
      el.textContent = `WASD Scuttle (Fast Sideways) · LMB Lunge · ${abKey} Burrow · ${intKey} Swap Shark`;
    } else if (app.myRole === ROLES.RACCOON) {
      el.textContent = `WASD Prowl · LMB Pounce · ${abKey} Keen Ears · ${intKey} Flush Cover / Lantern`;
    } else {
      el.textContent = `WASD Carve · Hold Space Submerge · LMB Breach Lunge · ${abKey} Electro-Sense`;
    }
  }

  tickTimers(dt) {
    if (this._bannerTimer > 0) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) $('director-banner').classList.add('hidden');
    }
    if (this._captionTimer > 0) {
      this._captionTimer -= dt;
      if (this._captionTimer <= 0) $('captions-box').classList.add('hidden');
    }
    if (this._calloutTimer > 0) {
      this._calloutTimer -= dt;
      if (this._calloutTimer <= 0) $('impact-callout')?.classList.add('hidden');
    }
  }

  updateOverlay(threat01 = 0, timeSec = 0) {
    const app = this.app;
    const overlay = $('env-overlay');
    const isUnder = (app.sceneMgr?.underwaterBlend || 0) > 0.45;
    overlay.classList.toggle('underwater', isUnder);
    overlay.classList.toggle('danger', app.myActor?.state === TURTLE_STATE.CARRIED);
    overlay.classList.toggle(
      'dehydrated',
      app.myActor?.role === ROLES.TURTLE && (app.myActor?.hydration ?? 100) < 28
    );
    overlay.classList.toggle('burrowed', Boolean(app.myActor?.burrowed));

    const panicActive = app.myActor?.role === ROLES.TURTLE && !app.myActor?.dead && threat01 > 0.16;
    overlay.classList.toggle('panic', panicActive);
    if (panicActive) {
      const pulse = 0.55 + 0.45 * Math.sin(timeSec * (5.5 + threat01 * 9.0));
      const alpha = Math.min(0.42, threat01 * 0.34 * pulse);
      overlay.style.setProperty('--panic-alpha', alpha.toFixed(3));
    }
  }

  updateHud() {
    const app = this.app;
    const actObj = ACTS.find((a) => a.id === app.actId) || ACTS[0];
    $('hud-act').textContent = `ACT ${actObj.id} · ${actObj.name}`;
    const mm = String(Math.floor(app.matchTime / 60)).padStart(2, '0');
    const ss = String(Math.floor(app.matchTime % 60)).padStart(2, '0');
    $('hud-timer').textContent = `${mm}:${ss}`;
    $('hud-alive').textContent = this.hudAliveText;

    const snr = app.voice.lastSnrDb;
    const ring = $('hud-mic-ring');
    ring.classList.toggle('talk', snr >= 10 && snr < 22);
    ring.classList.toggle('loud', snr >= 22);
    $('hud-mic-label').textContent = snr >= 22 ? 'ALERT' : snr >= 10 ? 'TALK' : 'QUIET';

    const a = app.myActor;
    if (!a) return;

    this.syncRoleVisibility();

    // Coastline Journey Progress bar
    const progWrap = $('hud-journey-wrap');
    if (progWrap) {
      const showProg = a.role === ROLES.TURTLE && !a.dead && !a.survived;
      progWrap.classList.toggle('hidden', !showProg);
      if (showProg) {
        const pct = Math.max(
          0,
          Math.min(100, ((a.z - WORLD.NEST_Z) / (WORLD.EXTRACTION_Z - WORLD.NEST_Z)) * 100)
        );
        $('hud-journey-fill').style.width = `${pct.toFixed(1)}%`;
      }
    }

    // Egg Hatch prompt
    const inEgg = a.role === ROLES.TURTLE && a.state === TURTLE_STATE.EGG;
    $('egg-prompt').classList.toggle('hidden', !inEgg);
    if (inEgg) {
      $('egg-bar-fill').style.width = `${Math.round((a.eggProgress || 0) * 100)}%`;
      const keyHint = document.querySelector('#egg-prompt .key-hatch');
      if (keyHint) {
        const gp = app.input.gamepadType;
        if (gp === 'playstation') {
          keyHint.innerHTML = 'Mash <kbd>✕</kbd> / <kbd>R2</kbd>, wiggle Left Stick, or press <kbd>Space</kbd> to hatch.';
        } else if (gp && gp !== 'none') {
          keyHint.innerHTML = 'Mash <kbd>A</kbd> / <kbd>RT</kbd>, wiggle Left Stick, or press <kbd>Space</kbd> to hatch.';
        } else {
          keyHint.innerHTML = 'Mash <kbd>Space</kbd>, wiggle, tap screen, or chirp into mic to hatch with your friends.';
        }
      }
    }

    if (a.role === ROLES.TURTLE) {
      $('stamina-label').textContent = a.drafting ? 'PACK · −30% COST' : 'STAMINA';
      $('bar-stamina').style.width = `${a.stamina}%`;
      $('bar-stamina').classList.toggle('exhausted', Boolean(a.sprintExhausted));
      $('bar-hydration').style.width = `${a.hydration}%`;
      const oxyRow = $('row-oxygen');
      if (oxyRow) {
        const inSurfZone = a.z > 140 || a.diveOxygen < BALANCE.MAX_DIVE_SEC - 0.1;
        oxyRow.classList.toggle('hidden', !inSurfZone);
        $('bar-oxygen').style.width = `${Math.round(((a.diveOxygen ?? BALANCE.MAX_DIVE_SEC) / BALANCE.MAX_DIVE_SEC) * 100)}%`;
      }
    } else {
      this._updatePredatorMeters(a);
    }

    this._updateContextPrompt(a);

    if (a.isSpectating && document.pointerLockElement) document.exitPointerLock?.();
    $('spectator-bar').classList.toggle('hidden', !a.isSpectating);
    if (a.isSpectating) {
      $('spectator-label').textContent = a.survived
        ? 'ESCAPED TO THE DEEP · WATCHING STRAGGLERS'
        : 'SPECTATING · OCEAN SPIRIT';
    }
  }

  _updatePredatorMeters(a) {
    const app = this.app;
    if (app.input.isTouchDevice) {
      const ability = $('tbtn-blend');
      const primary = $('tbtn-primary');
      const swap = $('tbtn-interact');
      swap.classList.toggle('hidden', a.role !== ROLES.RACCOON && !a.surfSwapReady);
      const action = a.surfSwapReady && !findNearestRaccoonInteractable(a, app.layout, app.envSync) ? 'SWAP' : 'USE';
      if (swap.textContent !== action) swap.textContent = action;
      const names = { seagull: 'SCREECH', crab: a.burrowed ? 'EMERGE' : 'BURROW', shark: 'SENSE', raccoon: 'LISTEN' };
      const label = a.abilityCd > 0 ? a.abilityCd.toFixed(1) + 's' : names[a.role];
      if (ability.textContent !== label) ability.textContent = label;
      ability.classList.toggle('cooldown', a.abilityCd > 0);
      const primLabel = a.carrying
        ? 'CLAMP'
        : a.role === ROLES.SEAGULL ? 'DIVE<br />GRAB' : a.role === ROLES.SHARK ? 'LUNGE' : 'GRAB';
      if (primary.innerHTML !== primLabel) primary.innerHTML = primLabel;
      primary.classList.toggle('cooldown', !a.carrying && (a.grabCd > 0 || a.eatLock > 0 || a.stuffed > 0));
    }
    const isSoloPred = (a.soloTarget || 0) > 0;
    $('row-pred-belly')?.classList.toggle('hidden', isSoloPred);
    $('row-pred-quota')?.classList.toggle('hidden', !isSoloPred);
    if (isSoloPred) {
      const eaten = a.aiEaten || 0;
      const target = a.soloTarget || 20;
      $('pred-quota-label').textContent = `HUNT QUOTA ${eaten}/${target}`;
      $('bar-pred-quota').style.width = `${Math.min(100, Math.round((eaten / target) * 100))}%`;
    } else {
      const pips = document.querySelectorAll('#belly-pips .pip');
      pips.forEach((p, idx) => p.classList.toggle('full', idx < (a.bellyPips || 0)));
    }

    const gaugeRow = $('row-pred-gauge');
    const gaugeLbl = $('pred-gauge-label');
    const gaugeBar = $('bar-pred-gauge');
    if (gaugeRow && gaugeLbl && gaugeBar) {
      if (a.role === ROLES.SEAGULL) {
        gaugeRow.classList.remove('hidden');
        const surfY = Math.max(
          getBeachHeight(a.x, a.z, app.layout),
          getWaterHeight(a.x, a.z, app.renderTime, app.layout)
        );
        const agl = Math.max(0, a.y - surfY);
        const inZone = agl <= 54;
        gaugeLbl.textContent = inZone ? `STRIKE ZONE (${Math.round(agl)}u)` : `ALTITUDE ${Math.round(agl)}u`;
        gaugeBar.style.width = `${Math.max(5, Math.min(100, Math.round((1 - agl / 150) * 100)))}%`;
        gaugeBar.classList.toggle('teal', inZone);
        gaugeBar.classList.toggle('exhausted', !inZone && a.wetFeathers > 0);
      } else if (a.role === ROLES.SHARK) {
        gaugeRow.classList.remove('hidden');
        gaugeLbl.textContent = a.breaching ? 'BREACH' : a.submerged ? 'SUBMERGED STALK · BREACH READY' : app.input.isTouchDevice ? 'SURFACE · HOLD DIVE' : 'SURFACE CRUISE · [SPACE] DIVE';
        gaugeBar.style.width = a.submerged ? '100%' : '45%';
        gaugeBar.classList.toggle('sky', Boolean(a.submerged));
        gaugeBar.classList.toggle('teal', !a.submerged);
      } else {
        gaugeRow.classList.add('hidden');
      }
    }

    const status =
      a.entryDelay > 0
        ? `HUNT OPENS IN ${a.entryDelay.toFixed(1)}s`
        : a.stuffed > 0
          ? `STUFFED (${a.stuffed}s)`
          : a.wetFeathers > 0
            ? `WET FEATHERS (${a.wetFeathers}s)`
            : a.carrying
              ? `CARRYING PREY (${(a.carryTimer || 0).toFixed(1)}s · ${Math.round((a.preyStruggle || 0) * 100)}% STRUGGLE)`
              : a.eatLock > 0
                ? `CHEWING (${a.eatLock}s)`
                : a.grabCd > 0
                  ? `LUNGE ${a.grabCd.toFixed(1)}s`
                  : a.burrowed
                    ? (a.ambushReady ? 'AMBUSH READY · GRAB' : 'CHARGING AMBUSH')
                    : a.abilityCd > 0
                      ? `ABILITY ${a.abilityCd}s`
                      : 'READY TO HUNT';
    $('hud-pred-status').textContent = a.chase > 0 ? 'CHASE +30% · ' + a.chase.toFixed(1) + 's' : status;
  }

  _updateContextPrompt(a) {
    const app = this.app;
    const ctxEl = $('context-prompt');
    let prompt = '';
    const roleNames = {
      seagull: 'LAUGHING GULL',
      crab: 'GHOST CRAB',
      raccoon: 'COASTAL RACCOON',
      shark: 'BLACKTIP SHARK',
    };
    if (a.state === TURTLE_STATE.CARRIED) {
      const pct = Math.round((a.carryStruggle || 0) * 100);
      const predLabel = roleNames[a.carryByRole] || 'PREDATOR';
      prompt = `GRABBED BY ${predLabel}! MASH [SPACE] TO BREAK FREE (${pct}%)`;
    } else if (a.role !== ROLES.TURTLE && a.carrying) {
      const t = (a.carryTimer || 0).toFixed(1);
      const pct = Math.round((a.preyStruggle || 0) * 100);
      if (a.role === ROLES.SEAGULL) {
        prompt = `CARRYING PREY (${t}s · STRUGGLE ${pct}%) — [LMB] CLAMP · [SPACE] CLIMB HIGH!`;
      } else if (a.role === ROLES.CRAB) {
        prompt = `CARRYING PREY (${t}s · STRUGGLE ${pct}%) — [LMB] CRUSH · DRAG TO BURROW!`;
      } else if (a.role === ROLES.SHARK) {
        prompt = `CARRYING PREY (${t}s · STRUGGLE ${pct}%) — [LMB] THRASH · HOLD [SPACE] DEEP DRAG!`;
      } else {
        prompt = `CARRYING PREY (${t}s · STRUGGLE ${pct}%) — [LMB] PIN BITE TO STOP ESCAPE!`;
      }
    } else if (a.state === TURTLE_STATE.FLIPPED) {
      prompt = `FLIPPED! TAP [A/D] OR [SPACE] TO RIGHT YOURSELF (${Math.round((a.selfRightProg || 0) * 100)}%)`;
    } else if (a.role === ROLES.RACCOON) {
      const interact = findNearestRaccoonInteractable(a, app.layout, app.envSync);
      if (interact) prompt = interact.label;
      else if (a.surfSwapReady) prompt = 'THE SWARM REACHES THE SURF — PRESS [E] TO BECOME REEF SHARK';
    } else if (a.surfSwapReady) {
      prompt = 'THE SWARM REACHES THE SURF — PRESS [E] TO BECOME REEF SHARK';
    } else if (a.role === ROLES.TURTLE && app._insideNestPit && a.state !== TURTLE_STATE.EGG && !a.dead) {
      const homeNest = app.layout?.nests?.[1] || app.layout?.nests?.[0];
      if (homeNest && Math.hypot(a.x - homeNest.x, a.z - homeNest.z) < homeNest.radius * 1.08) {
        prompt = 'IN THE NEST HOLE · HOLD [W] + [SHIFT] TO CLIMB OUT OVER THE RIM!';
      } else {
        app._insideNestPit = false;
        this.showCaption('[ERUPTED FROM THE NEST HOLE! WATCH FOR MINES & GULLS!]');
      }
    } else if (a.role === ROLES.TURTLE && a.z > 165 && !a.dead && !a.survived) {
      prompt = isInsideKelpBed(a.x, a.z, app.layout)
        ? 'SHELTERED IN REEF KELP · HIDDEN FROM SHARKS · DIVE [SPACE] TO SCOUT'
        : 'SWIM TO SARGASSUM · WATCH SHARK FIN WAKES · [SPACE] DIVE & USE KELP COVER';
    } else if (a.role === ROLES.TURTLE && !a.dead) {
      const nearCarried = app.friends.some(
        (f) => f.state === TURTLE_STATE.CARRIED && Math.hypot(f.x - a.x, f.z - a.z) < 42
      );
      const nearFlip = app.friends.some((f) => f.flipped && Math.hypot(f.x - a.x, f.z - a.z) < 42);
      if (nearCarried) prompt = '[E] HELP FREE YOUR CARRIED FRIEND!';
      else if (nearFlip) prompt = '[E] FLIP YOUR FRIEND UPRIGHT!';
    }
    if (app.input.isTouchDevice) {
      if (a.state === TURTLE_STATE.CARRIED) {
        const pct = Math.round((a.carryStruggle || 0) * 100);
        const predLabel = roleNames[a.carryByRole] || 'PREDATOR';
        prompt = `GRABBED BY ${predLabel}! Tap fast to break free (${pct}%)`;
      } else if (a.role !== ROLES.TURTLE && a.carrying) {
        const pct = Math.round((a.preyStruggle || 0) * 100);
        prompt =
          a.role === ROLES.SEAGULL
            ? `Tap CLAMP · Hold CLIMB to stop escape (${pct}%)`
            : a.role === ROLES.CRAB
              ? `Tap CLAMP · Drag prey to a burrow (${pct}%)`
              : a.role === ROLES.SHARK
                ? `Tap CLAMP · Hold DIVE for deep drag (${pct}%)`
                : `Tap CLAMP to pin struggling prey (${pct}%)`;
      } else if (a.state === TURTLE_STATE.FLIPPED) prompt = 'Tap repeatedly to flip over';
      else if (prompt.includes('[W]')) prompt = 'Drag up on the left to sprint out of the nest';
      else if (prompt.includes('[SPACE]')) prompt = 'Hold Dive to swim under waves';
      else if (prompt.includes('[E]')) {
        const action = $('tbtn-interact').textContent;
        prompt = a.surfSwapReady && prompt.includes('SHARK')
          ? 'Tap ' + action + ' to become a reef shark'
          : prompt.replace('[E]', action + ' ·');
      }
    } else if (app.input.gamepadType && app.input.gamepadType !== 'none' && prompt) {
      const ps = app.input.gamepadType === 'playstation';
      prompt = prompt
        .replace(/\[SPACE\]/g, ps ? '[✕]' : '[A]')
        .replace(/\[E\]/g, ps ? '[□]' : '[X]')
        .replace(/\[LMB\]/g, ps ? '[R2]' : '[RT]')
        .replace(/\[W\] \+ \[SHIFT\]/g, ps ? '[L-Stick] + [R2]' : '[L-Stick] + [RT]')
        .replace(/\[A\/D\]/g, '[L-Stick]');
    }
    ctxEl.textContent = prompt;
    ctxEl.classList.toggle('hidden', !prompt);
  }

  updateSoundRadar(dt) {
    const app = this.app;
    const radarEl = $('sound-radar');
    if (!radarEl || !app.myActor) return;

    for (let i = this._radarEntries.length - 1; i >= 0; i--) {
      this._radarEntries[i].life -= dt;
      if (this._radarEntries[i].life <= 0) this._radarEntries.splice(i, 1);
    }

    while (this._radarPool.length < this._radarEntries.length) {
      const span = document.createElement('span');
      span.className = 'radar-pip';
      radarEl.appendChild(span);
      this._radarPool.push(span);
    }

    for (let i = 0; i < this._radarPool.length; i++) {
      const node = this._radarPool[i];
      if (i < this._radarEntries.length) {
        const p = this._radarEntries[i];
        const dx = p.tx - app.myActor.x;
        const dz = p.tz - app.myActor.z;
        const relAngle = app.input.yaw - Math.atan2(dx, dz);
        const rx = Math.sin(relAngle) * 96;
        const ry = -Math.cos(relAngle) * 96;
        node.style.display = 'block';
        node.style.transform = `translate(${rx.toFixed(1)}px,${ry.toFixed(1)}px)`;
        node.style.background = p.color;
        node.style.opacity = String((p.life / p.maxLife).toFixed(2));
      } else {
        node.style.display = 'none';
      }
    }
  }

  renderEndScreen(summary) {
    const app = this.app;
    const isSoloPred = summary.totalHumans === 0 && app.myRole !== ROLES.TURTLE;
    if (isSoloPred) {
      const predWon = !summary.turtlesWon;
      $('end-headline').textContent = predWon ? 'Apex Predator of the Boil' : 'The Boil Slip-Streamed Past You';
      $('end-stats-line').textContent =
        `You devoured ${app.myActor?.aiEaten || 0} hatchlings · ` +
        `${summary.aiEscaped} of ${summary.aiTotal} AI turtles reached the Sargassum raft in ${summary.durationSec}s.`;
    } else {
      $('end-headline').textContent = summary.turtlesWon
        ? 'The Generation Reaches the Deep'
        : 'The Tide Belongs to the Hunters';
      $('end-stats-line').textContent =
        `${summary.escapedTurtles} of ${summary.totalHumans} human hatchlings escaped (quota ${summary.quotaNeeded}) · ` +
        `${summary.aiEscaped} of ${summary.aiTotal} AI turtles reached the Sargassum raft in ${summary.durationSec}s.`;
    }

    $('btn-rematch').textContent = app.isHost ? 'Next Beach!' : 'Back to Nest';

    $('awards-grid').innerHTML = (summary.awards || [])
      .map(
        (aw, idx) => `
        <div class="award-card" style="animation-delay:${idx * 90}ms">
          <div class="award-title">${escapeHtml(aw.title)}</div>
          <div class="award-winner">${escapeHtml(aw.winner)}</div>
          <div class="award-stat">${escapeHtml(aw.stat)}</div>
        </div>`
      )
      .join('');
  }
}
