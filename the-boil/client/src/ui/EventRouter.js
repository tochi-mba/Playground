import { ROLES } from '@shared/constants.js';
import { getBeachHeight, getWaterHeight, getWaveState } from '@shared/terrain.js';

/**
 * Handles predator sense pings (Keen Ears, Electro-Sense, Crab Seismic Sense).
 */
export function handleSensePings(app, { role, pings = [], silent = false, originX, originZ }) {
  const color = role === ROLES.SHARK ? 0x62e5ff : role === ROLES.CRAB ? 0xe0b566 : 0x6ce5c4;
  const hexStr = role === ROLES.SHARK ? '#62e5ff' : role === ROLES.CRAB ? '#e0b566' : '#6ce5c4';
  if (!silent) {
    app.sceneMgr?.triggerSensePulse?.(role);
    if (role === ROLES.SHARK) app.sound.playElectroSense(pings.length);
    else if (role === ROLES.RACCOON) app.sound.playKeenEars(pings.length);
    if (Number.isFinite(originX) && Number.isFinite(originZ)) {
      app.vfx.spawnRipple(
        originX,
        originZ,
        role === ROLES.SHARK ? 260 : 210,
        color,
        app.layout,
        1.35,
        app.renderTime
      );
    }
  }
  for (const p of pings) {
    const ringColor = p.diving ? 0x99d4ff : color;
    app.vfx.spawnRipple(p.x, p.z, p.diving ? 44 : 76, ringColor, app.layout, 1.45, app.renderTime);
    app.hud.pushRadarPing(p.x, p.z, hexStr);
  }
  if (!silent) {
    if (pings.length === 0) {
      app.hud.showCaption(
        role === ROLES.SHARK
          ? '[Electro-Sense: No Swimmers In Range Yet]'
          : '[Keen Ears: Quiet Sand — No Nearby Movement]'
      );
    } else {
      app.hud.showCaption(
        role === ROLES.SHARK
          ? `[Electro-Sense: ${pings.length} Bio-Electric Pulse${pings.length > 1 ? 's' : ''} Locked!]`
          : `[Keen Ears: ${pings.length} Movement Signature${pings.length > 1 ? 's' : ''} Heard!]`
      );
    }
  }
}

/**
 * Routes networked `game_event` payloads to 3D VFX, spatial Web Audio, camera shake,
 * blast craters, local prop state sync, and closed-caption / radar feedback.
 */
export function handleGameEvent(app, ev) {
  if (['human_eliminated', 'wild_kill', 'ai_eaten'].includes(ev.type)) {
    showBlood(app, ev);
  }
  if (ev.type === 'chirp' || ev.type === 'spirit_chirp') {
    if (ev.actorId !== app.myId) app.sound.playChirp(ev.chirpId, ev.loud, ev.x, ev.z);
    app.vfx.spawnRipple(ev.x, ev.z, ev.loud ? 160 : 60, ev.loud ? 0xd98a3c : 0x4ca89f, app.layout, 1.4, app.renderTime);
    app.hud.pushRadarPing(ev.x, ev.z, ev.loud ? '#d98a3c' : '#4ca89f');
  } else if (ev.type === 'noise_ripple') {
    app.vfx.spawnRipple(ev.x, ev.z, Math.min(220, ev.radius * 0.45), ev.loud ? 0xc95f4a : 0xd98a3c, app.layout, 1.4, app.renderTime);
    app.hud.pushRadarPing(ev.x, ev.z, '#c95f4a');
    app.hud.showCaption('[Loud Sound Rippling Across Sand]');
  } else if (ev.type === 'mine_armed') {
    app.sound.playMineClick(ev.x, ev.z);
    app.vfx.spawnRipple(ev.x, ev.z, 42, 0xff4522, app.layout, 0.45, app.renderTime);
    app.hud.pushRadarPing(ev.x, ev.z, '#ff4522');
    if (app.myActor && Math.hypot(ev.x - app.myActor.x, ev.z - app.myActor.z) < 75) {
      app.hud.showCaption('[CLICK! BEACH MINE ARMED — RUN!]');
    }
  } else if (ev.type === 'mine_exploded' || ev.type === 'artillery_exploded') {
    const isArt = ev.type === 'artillery_exploded';
    const scale = isArt ? 1.25 : 1.0;
    const by = Number.isFinite(ev.y) ? ev.y : getBeachHeight(ev.x, ev.z, app.layout) + 0.5;
    app.sound.playExplosion(ev.x, ev.z, scale);
    app.vfx.spawnExplosion(ev.x, by, ev.z, scale, app.layout);
    for (const hit of ev.casualties || []) showBlood(app, hit);
    app.beach.stampBlastCrater(ev.x, ev.z, ev.radius || (isArt ? 32 : 26));
    app.hud.pushRadarPing(ev.x, ev.z, '#ff8822');
    if (app.myActor) {
      const d = Math.hypot(ev.x - app.myActor.x, ev.z - app.myActor.z);
      if (d < 360) {
        const shake = Math.max(0.35, (1 - d / 360) * (isArt ? 3.8 : 3.0));
        app.sceneMgr.addShake(shake);
        app.input.rumble(240, Math.min(1, shake * 0.28), Math.min(1, shake * 0.36));
      }
      if (d < 220) {
        app.sceneMgr.triggerImpact(1.0, 0.045, 0xff7a28);
        app.hud.showImpactCallout('BOOOOM!', 'boom', 1.05);
      }
      if (d < 120) {
        app.hud.showCaption(isArt ? '[OFFSHORE SHELL DETONATED NEARBY!]' : '[BEACH MINE DETONATED!]');
      }
    }
  } else if (ev.type === 'artillery_incoming') {
    app.sound.playArtilleryWhistle(ev.x, ev.z, ev.dur || 1.85);
    app.vfx.spawnRipple(ev.x, ev.z, 54, 0xff6230, app.layout, ev.dur || 1.85, app.renderTime);
    app.hud.pushRadarPing(ev.x, ev.z, '#ff6230');
    app._activeArtillery.push({ x: ev.x, z: ev.z, timer: ev.dur || 1.85 });
    if (app.myActor && Math.hypot(ev.x - app.myActor.x, ev.z - app.myActor.z) < 95) {
      app.hud.showCaption('[INCOMING SHELL! CLEAR THE IMPACT ZONE!]');
    }
  } else if (ev.type === 'flare_launched') {
    app.sound.playFlareLaunch(ev.x, ev.z);
    app.vfx.spawnFlare(ev.x, ev.y || 155, ev.z);
  } else if (ev.type === 'crab_burrow') {
    app.sound.playBurrowDig(Boolean(ev.burrowed), ev.x, ev.z);
    app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.2, ev.z, 0xd8c3a2, ev.burrowed ? 16 : 24);
  } else if (ev.type === 'crab_ambush') {
    app.sound.playBurrowDig(false, ev.x, ev.z);
    app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.5, ev.z, 0xe8d4b4, 28);
    if (ev.actorId === app.myId) app.sceneMgr.addShake(0.7);
  } else if (ev.type === 'predator_telegraph') {
    app.sound.playTelegraphWarning(ev.role, ev.x, ev.z);
    app.vfx.spawnRipple(ev.x, ev.z, ev.role === ROLES.SEAGULL ? 52 : 38, 0xe86c52, app.layout, 0.72, app.renderTime);
    if (
      app.myActor &&
      app.myActor.role === ROLES.TURTLE &&
      Math.hypot(ev.x - app.myActor.x, ev.z - app.myActor.z) < 115
    ) {
      const msg =
        ev.role === ROLES.SEAGULL
          ? '[GULL SWOOPING! PRESS C TO TUCK!]'
          : ev.role === ROLES.SHARK
            ? '[SHARK FIN SURGING! HOLD SPACE TO DIVE UNDER JAWS!]'
            : '[SAND TREMOR — CRAB AMBUSH!]';
      app.hud.showCaption(msg);
    }
  } else if (ev.type === 'close_call') {
    app.sound.playCloseCall();
    app.sceneMgr.addShake(0.65);
    app.sceneMgr.triggerImpact(0.7, 0.03, ev.kind === 'tuck_deflect' ? 0xffe08a : 0x62f2ff);
    app.swarmRenderer.triggerHeroBounce(0.28);
    const msg =
      ev.kind === 'shark_dodge'
        ? '[SHARK DODGED! +Adrenaline Stamina]'
        : ev.kind === 'wave_duck'
          ? '[WAVE DUCKED! +Stamina]'
          : ev.kind === 'tuck_deflect'
            ? '[GULL DEFLECTED BY SHELL TUCK!]'
            : '[CLOSE CALL! +Adrenaline Stamina]';
    app.hud.showCaption(msg);
    if (ev.kind === 'shark_dodge') app.hud.showImpactCallout('SHARK DODGED!', 'cyan', 1.1);
    else if (ev.kind === 'wave_duck') app.hud.showImpactCallout('WAVE DUCKED!', 'cyan', 0.95);
    else if (ev.kind === 'tuck_deflect') app.hud.showImpactCallout('DEFLECTED!', 'gold', 0.95);
  } else if (ev.type === 'wave_tumble') {
    app.sound.playSplash(ev.x, ev.z);
    app.sceneMgr.addShake(1.6);
    app.input.rumble(180, 0.5, 0.7);
    app.vfx.spawnSplash(ev.x, getWaterHeight(ev.x, ev.z, app.renderTime, app.layout) + 1.2, ev.z, 22);
    app.hud.showCaption('[TUMBLED BY BREAKER! HOLD SPACE TO DIVE UNDER WAVES!]');
  } else if (ev.type === 'carry_clamp') {
    if (ev.predatorRole === ROLES.SHARK) app.sound.playSharkBite(true, ev.x, ev.z);
    else if (ev.predatorRole === ROLES.CRAB) app.sound.playCrabClack(true, ev.x, ev.z);
    else app.sound.playGrabSnap(ev.x, ev.z);
    if (ev.victimId === app.myId) {
      app.sceneMgr.addShake(1.25);
      app.sceneMgr.triggerImpact(0.55, 0.025, 0xff5442);
      app.input.rumble(130, 0.45, 0.7);
      app.hud.showCaption('[GRIP CLAMPED! STRUGGLE HARDER!]');
      app.hud.showImpactCallout('CLAMPED!', 'coral', 0.75);
    } else if (ev.predatorId === app.myId) {
      app.sceneMgr.addShake(0.45);
      app.sceneMgr.triggerImpact(0.45, 0.02, 0xff5442);
      app.input.rumble(80, 0.25, 0.45);
      app.hud.showImpactCallout('CLAMPED!', 'coral', 0.7);
    }
  } else if (ev.type === 'carry_escaped') {
    app.sound.playFlipSuccess();
    app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 2, ev.z, 0xe8d9be, 20);
    if (ev.victimId === app.myId) {
      app.sceneMgr.triggerImpact(0.95, 0.045, 0x62f2ff);
      app.swarmRenderer.triggerHeroBounce(0.45);
      app.hud.showCaption('[WRIGGLED FREE! RUN!]');
      app.hud.showImpactCallout('BROKE FREE!', 'cyan', 1.15);
    } else if (ev.predatorId === app.myId) {
      app.sceneMgr.addShake(0.8);
      app.input.rumble(140, 0.35, 0.5);
      app.hud.showCaption('[PREY WRIGGLED FREE! CLAMP OR USE COUNTERPLAY NEXT TIME!]');
    }
  } else if (ev.type === 'gull_screech') {
    app.sound.playGullScreech(ev.x, ev.z);
    app.vfx.spawnRipple(ev.x, ev.z, 190, 0xf4ede1, app.layout, 1.4, app.renderTime);
    app.hud.showCaption('[Gull Screech — Swarm Scattering!]');
    app.hud.pushRadarPing(ev.x, ev.z, '#f4ede1');
  } else if (ev.type === 'sealion_bark') {
    app.sound.playSeaLionBark(ev.x, ev.z);
    app.vfx.spawnRipple(ev.x, ev.z, 210, 0x89c4d1, app.layout, 1.5, app.renderTime);
    app.hud.showCaption('[Sea Lion Barked — Gulls Retreating!]');
  } else if (ev.type === 'ai_eaten' || ev.type === 'human_grabbed') {
    const role = ev.predatorRole || ev.role;
    if (role === ROLES.SHARK) {
      app.sound.playSharkBite(true, ev.x, ev.z);
      app.vfx.spawnSplash(ev.x, getWaterHeight(ev.x, ev.z, app.renderTime, app.layout) + 0.9, ev.z, 26);
    } else if (role === ROLES.CRAB) {
      app.sound.playCrabClack(true, ev.x, ev.z);
      app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.8, ev.z, 0xdccbb0, 18);
    } else {
      app.sound.playGrabSnap(ev.x, ev.z);
      app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 2, ev.z, 0xdccbb0, 18);
    }
    if (ev.victimId === app.myId) {
      app.sceneMgr.addShake(2.4);
      app.sceneMgr.triggerImpact(0.85, 0.04, 0xff5442);
      app.input.rumble(260, 0.7, 0.9);
      app.hud.showCaption(`[Grabbed by ${ev.predatorRole}! Mash SPACE to wriggle free!]`);
      app.hud.showImpactCallout('GRABBED!', 'coral', 1.0);
    } else if (ev.actorId === app.myId || ev.predatorId === app.myId) {
      app.sceneMgr.addShake(0.75);
      app.sceneMgr.triggerImpact(0.75, 0.035, 0xff5442);
      app.input.rumble(120, 0.35, 0.55);
      app.hud.showImpactCallout('SNATCHED!', 'coral', 0.9);
      if (ev.penaltyType === 'stuffed') app.hud.showCaption('[STUFFED! Digesting AI bots — slowed down!]');
    }
  } else if (ev.type === 'grab_miss') {
    if (ev.role === ROLES.SHARK) {
      app.sound.playSharkBite(false, ev.x, ev.z);
      app.vfx.spawnSplash(ev.x, getWaterHeight(ev.x, ev.z, app.renderTime, app.layout) + 0.7, ev.z, 16);
    } else if (ev.role === ROLES.CRAB) {
      app.sound.playCrabClack(false, ev.x, ev.z);
      app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.2, ev.z, 0xdccbb0, 10);
    } else if (ev.role === ROLES.SEAGULL) {
      if (ev.reason !== 'too_high') {
        app.sound.playBeakSnap(ev.x, ev.z);
        app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.5, ev.z, 0xdccbb0, 10);
      }
    } else if (ev.actorId === app.myId) {
      app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 1.5, ev.z, 0xdccbb0, 10);
    }
    if (ev.actorId === app.myId && ev.reason === 'too_high') {
      app.hud.showCaption('[HOLD LMB TO STOOP LOWER — RELEASE IN GREEN STRIKE ZONE!]');
    }
  } else if (ev.type === 'seaweed_flushed') {
    app.sound.playCoverFlush(ev.x, ev.z);
    app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 2, ev.z, 0x5c6f52, 18);
    const sw = app.layout?.seaweeds?.find((s) => s.id === ev.id);
    if (sw) sw.scatteredTimer = 18;
  } else if (ev.type === 'driftwood_flipped') {
    app.sound.playDriftwoodFlip(ev.x, ev.z);
    app.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, app.layout) + 2, ev.z, 0x7c6550, 20);
    const d = app.layout?.driftwoods?.find((x) => x.id === ev.id);
    if (d) d.flipped = Boolean(ev.flipped);
  } else if (ev.type === 'lantern_toggle') {
    app.sound.playLanternToggle(Boolean(ev.active), ev.x, ev.z);
    const L = app.layout?.lanterns?.find((l) => l.id === ev.id);
    if (L) L.active = Boolean(ev.active);
    if (ev.actorId === app.myId) {
      app.hud.showCaption(ev.active ? '[LANTERN LIT — LURING HATCHLINGS!]' : '[LANTERN EXTINGUISHED]');
    }
  } else if (ev.type === 'role_swapped' && ev.actorId === app.myId) {
    app.myRole = ev.newRole;
    if (app.myActor) {
      app.myActor.role = ev.newRole;
      if (Number.isFinite(ev.x)) app.myActor.x = ev.x;
      if (Number.isFinite(ev.y)) app.myActor.y = ev.y;
      if (Number.isFinite(ev.z)) app.myActor.z = ev.z;
      if (Number.isFinite(ev.yaw)) {
        app.myActor.yaw = ev.yaw;
        app.input.yaw = ev.yaw;
      }
      if (app._renderActor) Object.assign(app._renderActor, app.myActor);
    }
    app.sound.playSplash(ev.x, ev.z);
    app.vfx.spawnSplash(ev.x, getWaterHeight(ev.x, ev.z, app.renderTime, app.layout) + 1.0, ev.z, 28);
    app.hud.syncRoleVisibility();
    app.hud.updateControlsLegend();
    app.hud.syncTouchVisibility();
  } else if (ev.type === 'friend_flipped') {
    app.sound.playFlipSuccess();
    app.hud.showCaption('[Rescued an upside-down hatchling!]');
  } else if (ev.type === 'hatched' && ev.actorId === app.myId) {
    app.input.rumble(140, 0.5, 0.7);
    app.sceneMgr.triggerImpact(0.85, 0.04, 0xffe08a);
    app.swarmRenderer.triggerHeroBounce(0.42);
    app.vfx.spawnSandPuff(ev.x, (app.myActor?.y || 30) + 2, ev.z, 0xe8d9be, 26);
    app.hud.showImpactCallout('HATCHED!', 'gold', 1.1);
    app._insideNestPit = true;
  } else if (ev.type === 'human_escaped' && ev.actorId === app.myId) {
    app.sound.playVictory();
    app.sceneMgr.triggerImpact(0.9, 0.04, 0x62f2ff);
    app.hud.showCaption('[YOU REACHED THE SARGASSUM RAFT!]');
    app.hud.showImpactCallout('SAFE IN THE DEEP!', 'cyan', 2.0);
  } else if (ev.type === 'ai_knocked_flip' && ev.victimId === app.myId) {
    app.sceneMgr.addShake(1.8);
    app.input.rumble(200, 0.5, 0.8);
    app.hud.showCaption(`[Flipped by wild ${ev.role}! Tap A/D or SPACE to right yourself!]`);
  }
}

function showBlood(app, { x, y, z }) {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const water = z >= getWaveState(app.renderTime, x).swashZ;
  const surface = water ? getWaterHeight(x, z, app.renderTime, app.layout) : getBeachHeight(x, z, app.layout);
  app.vfx.spawnBlood(x, y ?? surface + 1, z, water);
  if (!water) app.beach.stampBlood(x, z);
}
