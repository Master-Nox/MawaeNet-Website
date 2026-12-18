/* ==========================================================================
   MawaeNet Sim — art.js
   Procedural art constants, entity uniform capacities, and pre-allocated
   buffers for non-wall building entities (turrets, watchtowers, decoys,
   research labs, acid mortars). No image assets; pure GLSL low-bit palette.
   ========================================================================== */
(() => {
  'use strict';
  const S = (window.SIM = window.SIM || {});

  // Entity uniform array capacities: STRUCT_FS holds turrets/watchtowers/decoys/labs/mortars
  // (<= 186 vec4s), SPORE_FS holds spore emitters/clouds (<= 96 vec4s), and FARM_LINK_FS
  // holds farm-network veins (<= 103 vec4s) — all safely under the GLES 3.0 minimum of 224 vec4s.
  const MAX_TURRETS = 40;
  const MAX_WATCHTOWERS = 32;
  const MAX_DECOYS = 24;
  const MAX_LABS = 32;
  const MAX_MORTARS = 16;
  const MAX_SPORE_EMITTERS = 32;
  const MAX_SPORE_CLOUDS = 24;
  const MAX_FARM_LINKS = 96; // farm-network vein segments (myco_farmnet), packed in render.js

  S.MAX_TURRETS = MAX_TURRETS;
  S.MAX_WATCHTOWERS = MAX_WATCHTOWERS;
  S.MAX_DECOYS = MAX_DECOYS;
  S.MAX_LABS = MAX_LABS;
  S.MAX_MORTARS = MAX_MORTARS;
  S.MAX_SPORE_EMITTERS = MAX_SPORE_EMITTERS;
  S.MAX_SPORE_CLOUDS = MAX_SPORE_CLOUDS;
  S.MAX_FARM_LINKS = MAX_FARM_LINKS;

  // Pre-allocated uniform buffers packed each frame by render.js
  S.turretData = new Float32Array(MAX_TURRETS * 4);
  S.watchtowerData = new Float32Array(MAX_WATCHTOWERS * 4);
  S.decoyData = new Float32Array(MAX_DECOYS * 4);
  S.labData = new Float32Array(MAX_LABS * 4);
  S.mortarData = new Float32Array(MAX_MORTARS * 4);
  S.sporeEmitterData = new Float32Array(MAX_SPORE_EMITTERS * 4);
  S.sporeCloudData = new Float32Array(MAX_SPORE_CLOUDS * 4);
  S.farmLinkData = new Float32Array(MAX_FARM_LINKS * 4);

  // Shared art constants referenced by shaders.js, render.js, and structures.js
  S.ART = {
    // Sentinel colSlot in entity uniform z-packing meaning abandoned/neutral (owner 0)
    NEUTRAL_COL_SLOT: 63,

    // Research Lab state bitflags packed into uLabs[i].z (multiples of 64)
    LAB_FLAG_VAULTED: 1,
    LAB_FLAG_OVERCLOCKED: 2,
    LAB_FLAG_TRAPPED: 4,
    LAB_FLAG_RESEARCHING: 8,

    // Bounding radii in CSS px used by ANT_VS quad sizing & ANT_FS discard bounds
    UNIT_RADII: {
      worker: 6.2,
      workerCarry: 7.4,
      soldier: 8.8,
      soldierCarry: 9.6,
      archer: 9.8,
      healer: 6.6,
      scout: 8.4,
      leader: 11.0,
      shieldguard: 9.8,
      broodmother: 10.6,
      hatchery: 11.6,
      saboteur: 9.6
    },

    // Entity visual footprints in CSS px used by STRUCT_FS
    STRUCT_RADII: {
      turret: 14.5,
      watchtowerX: 12.5,
      watchtowerY: 18.0,
      decoy: 18.0,
      lab: 16.5,
      mortar: 13.5
    }
  };
})();
