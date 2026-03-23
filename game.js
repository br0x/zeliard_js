// --- Engine Configuration ---
const TILE_WIDTH = 20;
const TILE_HEIGHT = 20;
const VIEW_COLS = 28;
const VIEW_ROWS = 18;

// --- Setup Canvas ---
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
canvas.width = VIEW_COLS * TILE_WIDTH;
canvas.height = VIEW_ROWS * TILE_HEIGHT;

const swords = {
  training: {
    char: 'ރ',
    baseDamage: 1,
    name: 'Training Sword',
  },
  wiseMans: {
    char: '🗡',
    baseDamage: 2,
    name: 'Wise Man\'s Sword',
  },
  fairyFlame: {
    char: '𓌜',
    baseDamage: 3,
    name: 'Fairy Flame Sword',
  },
};

const shields = {
  clay: {
    char: '⛨',
    maxHp: 30,
    name: 'Clay Shield',
  },
  wiseMans: {
    char: '🛡️',
    maxHp: 80,
    name: `Wise Man's Shield`,
  },
  stone: {
    char: '🛡️',
    maxHp: 180,
    name: 'Stone Shield',
  },
};

// --- Current Map State ---
let currentMap = null;
let map = [];
let metadata = null;
let mapWidth = 0;
let mapHeight = 0;

// --- Game State ---
let lastTimestamp = 0; // Timestamp of last frame
let fps = 0;

// PHYSICS TUNING - Linear Physics (time-based trajectories)
// Horizontal movement
const moveSpeed = 0.05;       // tiles per frame (horizontal walking speed)
const slipSpeed = 0.015;      // tiles per frame (slippery tile push)

// Vertical movement
const climbSpeed = 0.025;     // tiles per frame (rope climbing)
const fallSpeed = 0.05;       // tiles per frame (constant falling speed)

// Jump trajectories (time-based, seconds)
// Short jump: rise 0.15s, apex 0.17s, fall 0.15s (total ~0.47s)
// Long jump: rise 0.30s, apex 0.17s, fall 0.30s (total ~0.77s)
const JUMP_SHORT_RISE_TIME = 0.15;   // seconds to reach apex (1 tile high)
const JUMP_LONG_RISE_TIME = 0.30;    // seconds to reach apex (2 tiles high)
const JUMP_APEX_TIME = 0.17;         // seconds at apex (flat top)
const JUMP_SHORT_FALL_TIME = 0.15;   // seconds to fall from short jump apex
const JUMP_LONG_FALL_TIME = 0.30;    // seconds to fall from long jump apex
const RECOVERY_DELAY = 5; // seconds to recover 1 unit of health

// Timing
const keyDelay = 0.05;            // input timing threshold (seconds)
const TURN_DELAY = 0.15;          // direction change delay (~9 frames at 60fps)

const player = {
  xp: 0,
  lifeMax: 25,
  life: 20, // in dungeons, restore life with some predefined recovery speed each frame, until lifeMax
  currentSword: swords.training,
  currentShield: shields.clay.char,
  currentShieldHp: shields.clay.maxHp,
  gold: 100,
  currentAlmas: 0,
  bankMoney: 0,
  x: 0, // absolute position (from the left of the map) of the player's left edge
  y: 0, // absolute position (from the top of the map) of the player's feet bottom
  vx: 0,
  vy: 0,
  direction: 0, // -1 = left, 1 = right, 0 = on the rope
  width: 0.99,
  // Height is ~3 tiles (2.99 allows sliding through 3-block gaps without friction)
  height: 2.99,
  normalHeight: 2.99,
  squatHeight: 1.99,
  
  // Physics mode (linear physics state machine)
  mode: 'normal', // 'normal' | 'squat' | 'jump' | 'rope' | 'move' | 'fall'
  
  // Jump trajectory state (time-based)
  jumpType: null,      // 'short' | 'long' | null
  jumpPhase: null,     // 'rising' | 'apex' | 'falling' | 'normalLanding' | 'squatLanding' | null
  jumpTime: 0,         // time elapsed since jump started (seconds)
  jumpStartTime: 0,    // timestamp when jump started (for time calculation)
  jumpStartX: null,    // X position when jump started
  jumpStartY: null,    // Y position when jump started (for camera)
  jumpStartDirection: 1, // direction at jump start (-1 = left, 1 = right)
  jumpDx: 0,           // total horizontal distance for this jump
  jumpTargetX: 0,      // target X position when landing
  jumpVx: 0,           // constant horizontal velocity for this jump
  
  // Legacy flags (kept for compatibility during migration)
  onGround: false,
  overRope: false,
  climbing: false,
  squatting: false,
  jumpLocked: false, // true allows continuous jumping
  isLowCeiling: false,
  overSlippery: false,
  justLanded: false,
  justLandedFrame: false,
  inDoorZone: false,  // Track if player is in openedDoor zone
  doorTransition: null  // Store pending door transition
};

const keys = {
  ArrowUp: false,
  ArrowDown: false,
  ArrowLeft: false,
  ArrowRight: false,
  Space: false,
  Enter: false,
  Alt: false
};

const keyTimers = {
  ArrowLeft: 0,
  ArrowRight: 0,
  ArrowUp: 0,
};

// Track direction at the moment each movement key was first pressed
const keyStartDirection = {
  ArrowLeft: 1,
  ArrowRight: 1
};

// --- Utilities ---
function wrap(n, max) {
  return ((n % max) + max) % max;
}

function getTile(x, y) {
  const wx = wrap(Math.floor(x), mapWidth);
  const wy = wrap(Math.floor(y), mapHeight);
  
  // Check if this position is part of a destroyable block
  if (metadata?.destroyable) {
    const d = metadata.destroyable;
    if (wx >= d.x && wx < d.x + 2 && wy >= d.y && wy < d.y + 2) {
      return d.char;
    }
  }
  
  return map[wy][wx];
}

function isRope(char) {
  return char === '!' || char === '"';
}

function isDestroyable(x, y) {
  if (!metadata?.destroyable) {
    return false;
  }
  const d = metadata.destroyable;
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  return fx >= d.x && fx < d.x + 2 && fy >= d.y && fy < d.y + 2;
}

function isMarkedPortal(char, x, y) {
  if (!metadata?.townNames) {
    return false;
  }
  for (const townSigns of metadata.townNames) {
    const townKey = Object.keys(townSigns)[0];
    if (!townKey.includes(char)) continue;
    const charIndex = townKey.indexOf(char);
    const expectedX = x - charIndex;
    for (let i = 0; i < townKey.length; i++) {
      const checkX = expectedX + i;
      const checkChar = getTile(checkX, y);
      if (checkChar !== townKey[i]) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function isPortalEdge(char, x, y) {
  if (!metadata?.townNames) {
    return false;
  }
  for (const townSigns of metadata.townNames) {
    const townKey = Object.keys(townSigns)[0];
    if (!townKey.includes(char)) continue;
    const charIndex = townKey.indexOf(char);
    const expectedX = x - charIndex;
    for (let i = 0; i < townKey.length; i++) {
      const checkX = expectedX + i;
      const checkChar = getTile(checkX, y);
      if (checkChar !== townKey[i]) {
        return false;
      }
    }
    const firstChar = townKey[0];
    const lastChar = townKey[townKey.length - 1];
    return char === firstChar || char === lastChar;
  }
  return false;
}

function isSlippery(char) {
  return char === (metadata?.slipLeftChar ?? undefined) 
    || char === (metadata?.slipRightChar ?? undefined);
}

function slipDirection(char) {
  if (char === metadata?.slipLeftChar) return -1;
  if (char === metadata?.slipRightChar) return 1;
  
  return 0;
}

function isDecoration(char) {
  return metadata?.decorations?.includes?.(char) ?? false;
}

const isSolid = (c, x, y) => c && 
  c !== ' ' && !isDecoration(c) && !isRope(c) && !isMarkedPortal(c, x, y);

// --- Map Loading ---
function initializeMap(mapName, spawnOverride = null) {
  const mapInfo = loadMap(mapName);
  if (!mapInfo) return;
  
  currentMap = mapInfo;
  
  // Parse map data
  map = mapInfo.data.split('\n').filter(row => row.trim().length > 0 || row.length > 0);
  mapWidth = 0;
  for (let row of map) {
    if (row.length > mapWidth) mapWidth = row.length;
  }
  // Pad rows to uniform width
  map = map.map(row => row.padEnd(mapWidth, ' '));
  mapHeight = map.length;
  metadata = mapInfo.metadata;
  
  // Spawn player
  const spawn = spawnOverride || (metadata?.spawn) || { x: 0, y: 0 };
  spawnPlayer(spawn.x, spawn.y, spawn.direction);
}

// --- Spawn Logic ---
function spawnPlayer(x, y, direction) {
    player.x = x;
    player.y = y;
    player.direction = direction || 1;
    player.vx = 0;
    player.vy = 0;
    player.justLanded = true; // center camera on player
    player.mode = 'normal';
    player.jumpType = null;
    player.jumpPhase = null;
    player.jumpTime = 0;
    player.jumpStartTime = 0;
    player.jumpStartX = null;
    player.jumpStartY = null;
    player.jumpStartDirection = 1;
    player.jumpDx = 0;
    player.jumpTargetX = 0;
    player.jumpVx = 0;
    player.onGround = true;
    player.climbing = false;
    // Reset key start directions
    keyStartDirection.ArrowLeft = player.direction;
    keyStartDirection.ArrowRight = player.direction;
}

// Initialize the first map
initializeMap('felishikasCastle');

// --- Input Handling ---
window.addEventListener('keydown', e => {
  if(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.code))
    e.preventDefault();

  if(e.code === 'Space') keys.Space = true;
  if(e.code === 'AltLeft' || e.code === 'AltRight') keys.Alt = true;
  if(e.code === 'Enter') keys.Enter = true;

  // Start timer for directional keys
  if(e.code === 'ArrowLeft' && !keys.ArrowLeft) {
    keys.ArrowLeft = true;
    keyTimers.ArrowLeft = 0;
  }
  if(e.code === 'ArrowRight' && !keys.ArrowRight) {
    keys.ArrowRight = true;
    keyTimers.ArrowRight = 0;
    // Store direction at the moment the key was pressed
    keyStartDirection.ArrowRight = player.direction;
  }
  if(e.code === 'ArrowUp' && !keys.ArrowUp) {
    keys.ArrowUp = true;
    keyTimers.ArrowUp = 0;
  }

  if(keys.hasOwnProperty(e.code)) keys[e.code] = true;
  if(keys.hasOwnProperty(e.key)) keys[e.key] = true; // Fallback
});

window.addEventListener('keyup', e => {
  if(e.code === 'Space') keys.Space = false;
  if(e.code === 'AltLeft' || e.code === 'AltRight') keys.Shift = false;
  if(keys.hasOwnProperty(e.code)) keys[e.code] = false;
  if(keys.hasOwnProperty(e.key)) keys[e.key] = false;

  // Reset timers on key release
  if(e.code === 'ArrowLeft') {
    keyTimers.ArrowLeft = 0;
    keyStartDirection.ArrowLeft = player.direction;
  }
  if(e.code === 'ArrowRight') {
    keyTimers.ArrowRight = 0;
    keyStartDirection.ArrowRight = player.direction;
  }
  if(e.code === 'ArrowUp') {
    keyTimers.ArrowUp = 0;
    // Trigger door transition on key release if player is in door zone
    if (player.inDoorZone && player.doorTransition) {
      transitionToMap(player.doorTransition.targetMap, player.doorTransition.targetSpawn);
      player.inDoorZone = false;
      player.doorTransition = null;
    }
  }
});

function updateElementText(elementId, value) {
    const el = document.getElementById(elementId);
    if (el && value) {
        el.textContent = value;
    }
}

// --- UI Functions ---
let lifeFillCurrentEl = null;
let lifeFillMaxEl = null;

function initLifeBar() {
    lifeFillCurrentEl = document.querySelector('.life-fill-current');
    lifeFillMaxEl = document.querySelector('.life-fill-max');
    setLife(player.life, player.lifeMax);
}

function setLife(currentLife, maxLife) {
    if (lifeFillCurrentEl && lifeFillMaxEl) {
        const maxPercent = maxLife; // lifeMax=25 means 25% width
        const currentPercent = currentLife; // life=20 means 20% width
        lifeFillMaxEl.style.width = maxPercent + '%';
        lifeFillCurrentEl.style.width = currentPercent + '%';
    }
}

// --- Physics Update ---
function update() {
    const dt = 1/60; // Assume 60 FPS for keyframe timing
    const up = keys.ArrowUp;
    const down = keys.ArrowDown;
    const left = keys.ArrowLeft;
    const right = keys.ArrowRight;

    // Update key timers
    if (left) keyTimers.ArrowLeft += dt;
    if (right) keyTimers.ArrowRight += dt;
    if (up) keyTimers.ArrowUp += dt;

    // --- 0. DIRECTION UPDATE ---
    if (left) player.direction = -1;
    else if (right) player.direction = 1;

    // --- 1. ROPE LOGIC ---
    const headX = player.x + player.width / 2;
    const headY = player.y - 2.5;
    const headTile = getTile(headX, headY);

    if (isRope(headTile)) {
        player.overRope = true;
    } else {
        player.overRope = false;
    }

    // Debug: log rope detection
    if (player.overRope && !player.climbing) {
        console.log(`Rope detected at head (${headX.toFixed(2)}, ${headY.toFixed(2)}): '${headTile}', overRope=${player.overRope}`);
    }

    // Track if we're initiating actions this frame
    let jumpInitiated = false;
    let ropeClimbInitiated = false;

    // --- 2. CHECK FOR JUMP INITIATION (before mode determination) ---
    if (player.onGround && up && !player.squatting && keyTimers.ArrowUp >= keyDelay && !player.inDoorZone && !player.climbing) {
        // Get the direction the player was facing when they started pressing the current movement key
        let startDir = player.direction;
        if (left) startDir = keyStartDirection.ArrowLeft;
        else if (right) startDir = keyStartDirection.ArrowRight;
        startJump(startDir);
        jumpInitiated = true;
    }

    // --- 3. CHECK FOR ROPE CLIMB INITIATION ---
    // Can initiate rope climb if: over rope, pressing up/down, not already climbing
    // Also works during jump mode (to catch rope mid-jump)
    const ropeClimbCondition = player.overRope && (up || down) && !player.climbing;
    if (player.overRope) {
        console.log(`Rope check: overRope=${player.overRope}, up=${up}, down=${down}, climbing=${player.climbing}, condition=${ropeClimbCondition}`);
    }
    if (ropeClimbCondition) {
        console.log(`Attempting rope climb: overRope=${player.overRope}, up=${up}, down=${down}, climbing=${player.climbing}, mode=${player.mode}`);
        player.climbing = true;
        player.vx = 0;
        player.vy = 0;
        // Cancel jump state if jumping
        if (player.mode === 'jump') {
            player.mode = 'rope';
            player.jumpType = null;
            player.jumpPhase = null;
            player.jumpTime = 0;
        }
        // Snap to rope center
        const tileX = Math.floor(headX);
        player.x = tileX + 0.5 - (player.width / 2);
        console.log(`Rope climb started at x=${player.x.toFixed(2)}, y=${player.y.toFixed(2)}`);
        ropeClimbInitiated = true;
    }

    // --- 4. MODE DETERMINATION (skip if jump/rope initiated) ---
    if (!jumpInitiated && !ropeClimbInitiated) {
        determineMode();
    } else {
        // Preserve mode if action initiated
        if (jumpInitiated) {
            player.onGround = false;
        }
        if (ropeClimbInitiated) {
            player.mode = 'rope';
            player.onGround = false;
        }
    }

    // --- 5. APPLY MODE-SPECIFIC PHYSICS ---
    applyPhysics(dt);

    // --- 6. COLLISION DETECTION AND RESOLUTION ---
    resolveCollisions();

    // --- 7. SQUAT LOGIC ---
    const isMovingHorizontally = left || right;
    if (down && player.onGround && !player.overRope && !isMovingHorizontally && player.mode !== 'jump') {
        player.squatting = true;
    } else {
        player.squatting = false;
    }

    // --- 8. WRAPPING ---
    if (player.x < 0) player.x += mapWidth;
    if (player.x >= mapWidth) player.x -= mapWidth;
    if (player.y < 0) player.y += mapHeight;
    if (player.y >= mapHeight) player.y -= mapHeight;

    // --- 9. CHECK MAP TRANSITIONS ---
    checkMapTransitions();

    // --- 10. UPDATE LEGACY FLAGS ---
    updateLegacyFlags();
}

// --- Mode Determination ---
function determineMode() {
    const wasInAir = !player.onGround;

    // Check ground status
    const groundCheck = checkCollision(player.x, player.y + 0.01);

    // If climbing, stay in rope mode
    if (player.climbing) {
        player.mode = 'rope';
        player.onGround = false;
        return;
    }

    // If in jump mode, preserve it until landing
    if (player.mode === 'jump') {
        if (groundCheck && player.vy >= 0) {
            // Landed (only if moving down or stationary vertically)
            player.onGround = true;
            player.justLanded = true;
            player.mode = 'normal';
            player.jumpType = null;
            player.jumpPhase = null;
            player.jumpTime = 0;
        } else {
            player.onGround = false;
        }
        return;
    }

    // Ground check for non-jump modes
    if (groundCheck && !player.overRope) {
        player.onGround = true;
        if (player.mode === 'fall') {
            player.justLanded = true;
        }
        if (!keys.ArrowLeft && !keys.ArrowRight && Math.abs(player.vx) < 0.01) {
            player.mode = 'normal';
        } else {
            player.mode = 'move';
        }
    } else {
        player.onGround = false;
        if (player.mode === 'normal' || player.mode === 'move' || player.mode === 'squat') {
            // Just left the ground (walked off ledge)
            if (wasInAir === false) {
                player.jumpStartY = player.y;
            }
            player.mode = 'fall';
        }
    }
}

// --- Apply Physics Based on Mode ---
function applyPhysics(dt) {
    const left = keys.ArrowLeft;
    const right = keys.ArrowRight;
    const up = keys.ArrowUp;
    const down = keys.ArrowDown;

    // Reset velocity
    player.vx = 0;
    player.vy = 0;

    switch (player.mode) {
        case 'normal':
        case 'squat':
            // No movement, snap to tile
            if (!left && !right && !player.overSlippery) {
                player.x = Math.round(player.x);
            }
            // Check for slippery tiles
            if (player.onGround) {
                const slipTile = getTile(player.x + 0.5, player.y - 0.01);
                player.overSlippery = isSlippery(slipTile);
                if (player.overSlippery) {
                    const slipDir = slipDirection(slipTile);
                    player.vx = slipDir * slipSpeed;
                }
            }
            // Check low ceiling
            const checkX = player.x + player.width / 2;
            const checkY = player.y - 5.5;
            player.isLowCeiling = isSolid(getTile(checkX, checkY), checkX, checkY);
            break;

        case 'move':
            // Horizontal movement with turn delay
            if (left && keyTimers.ArrowLeft >= keyDelay) {
                player.vx = -moveSpeed;
            } else if (right && keyTimers.ArrowRight >= keyDelay) {
                player.vx = moveSpeed;
            }
            // Slippery tiles
            if (player.onGround) {
                const slipTile = getTile(player.x + 0.5, player.y - 0.01);
                player.overSlippery = isSlippery(slipTile);
                if (player.overSlippery) {
                    const slipDir = slipDirection(slipTile);
                    player.vx += slipDir * slipSpeed;
                }
            }
            break;

        case 'jump':
            // Keyframe-based jump trajectory
            updateJumpTrajectory(dt);
            break;

        case 'rope':
            // Rope climbing
            player.vx = 0;
            if (up) player.vy = -climbSpeed;
            if (down) player.vy = climbSpeed;
            // Snap to rope center
            const ropeHeadX = player.x + player.width / 2;
            const ropeTileX = Math.floor(ropeHeadX);
            player.x = ropeTileX + 0.5 - (player.width / 2);
            // Disengage on left/right
            if (left || right) {
                player.climbing = false;
                player.mode = 'fall';
                player.vx = (left ? -1 : 1) * 0.05;
                console.log(`Rope climb ended, switching to fall mode`);
            }
            break;

        case 'fall':
            // Constant falling speed
            player.vy = fallSpeed;
            // Horizontal movement while falling
            if (left) {
                player.vx = -moveSpeed * 0.5; // Slower horizontal in air
                player.direction = -1;
            } else if (right) {
                player.vx = moveSpeed * 0.5;
                player.direction = 1;
            }
            break;
    }
}

// --- Start Jump ---
function startJump(previousDirection) {
    const left = keys.ArrowLeft;
    const right = keys.ArrowRight;

    // Determine jump type (short vs long)
    const isLongJump = keyTimers.ArrowUp >= 5 * keyDelay;
    player.jumpType = isLongJump ? 'long' : 'short';

    // Determine direction relationship using previous direction (before this frame's update)
    const movingRight = right && !left;
    const movingLeft = left && !right;
    const sameDirection = (movingRight && previousDirection === 1) ||
                          (movingLeft && previousDirection === -1);
    const oppositeDirection = (movingRight && previousDirection === -1) ||
                               (movingLeft && previousDirection === 1);
    const noHorizontal = !left && !right;

    // Set jump parameters based on trajectory table
    // Positive jumpDx = jump right, Negative jumpDx = jump left
    if (player.jumpType === 'short') {
        if (noHorizontal) {
            player.jumpDx = 0; // Up in place
        } else if (oppositeDirection) {
            player.jumpDx = 0; // Turn in place (no horizontal movement) - Case 3
        } else if (sameDirection && movingRight) {
            player.jumpDx = 3; // Short jump right - Case 2
        } else if (sameDirection && movingLeft) {
            player.jumpDx = -3; // Short jump left
        } else {
            player.jumpDx = 0; // Fallback
        }
    } else { // long jump
        if (noHorizontal) {
            player.jumpDx = 0; // Up in place
        } else if (oppositeDirection) {
            player.jumpDx = movingRight ? 4 : -4; // Opposite direction (4 tiles in direction of travel) - Case 6
        } else if (sameDirection && movingRight) {
            player.jumpDx = 5; // Long jump right - Case 5
        } else if (sameDirection && movingLeft) {
            player.jumpDx = -5; // Long jump left
        } else {
            player.jumpDx = 0; // Fallback
        }
    }

    // Initialize jump state
    player.jumpTime = 0;
    player.jumpPhase = 'rising';
    player.jumpStartX = player.x;
    player.jumpStartY = player.y;
    player.jumpStartTime = performance.now(); // Store timestamp for time-based calculation
    player.jumpStartDirection = previousDirection; // Store facing direction at jump start
    player.onGround = false;
    player.mode = 'jump';
    player.isHighJump = (player.jumpType === 'long');
    player.climbing = false; // Ensure climbing is false

    // Calculate target X and horizontal velocity based on jump type
    player.jumpTargetX = player.x + player.jumpDx;
    const totalTime = player.jumpType === 'short'
        ? (JUMP_SHORT_RISE_TIME + JUMP_APEX_TIME + JUMP_SHORT_FALL_TIME)
        : (JUMP_LONG_RISE_TIME + JUMP_APEX_TIME + JUMP_LONG_FALL_TIME);
    player.jumpVx = player.jumpDx / totalTime; // Constant horizontal velocity

    console.log(`Jump started: type=${player.jumpType}, dx=${player.jumpDx}, movingRight=${movingRight}, previousDirection=${previousDirection}, oppositeDirection=${oppositeDirection}`);
}

// --- Update Jump Trajectory (Time-based) ---
function updateJumpTrajectory(dt) {
    const left = keys.ArrowLeft;
    const right = keys.ArrowRight;

    // Calculate elapsed time since jump start
    const now = performance.now();
    player.jumpTime = (now - player.jumpStartTime) / 1000; // Convert to seconds
    
    const jumpType = player.jumpType;
    const isShort = jumpType === 'short';
    
    // Determine phase and timing based on jump type
    const riseTime = isShort ? JUMP_SHORT_RISE_TIME : JUMP_LONG_RISE_TIME;
    const fallTime = isShort ? JUMP_SHORT_FALL_TIME : JUMP_LONG_FALL_TIME;
    const apexTime = JUMP_APEX_TIME;
    
    const totalTime = riseTime + apexTime + fallTime;
    
    // Check for upgrade from short to long jump while still rising
    // Only vertical trajectory changes - horizontal distance is fixed at jump start
    if (isShort && player.jumpPhase === 'rising' && 
        keys.ArrowUp && keyTimers.ArrowUp >= 5 * keyDelay) {
        player.jumpType = 'long';
        player.isHighJump = true;
        console.log(`Jump UPGRADED to long at t=${player.jumpTime.toFixed(2)}s`);
    }
    
    // Recalculate with possibly updated jump type
    const isShortNow = player.jumpType === 'short';
    const riseTimeNow = isShortNow ? JUMP_SHORT_RISE_TIME : JUMP_LONG_RISE_TIME;
    const fallTimeNow = isShortNow ? JUMP_SHORT_FALL_TIME : JUMP_LONG_FALL_TIME;
    const totalTimeNow = riseTimeNow + apexTime + fallTimeNow;
    
    // Determine phase based on time
    if (player.jumpTime < riseTimeNow) {
        player.jumpPhase = 'rising';
    } else if (player.jumpTime < riseTimeNow + apexTime) {
        player.jumpPhase = 'apex';
    } else if (player.jumpTime < totalTimeNow) {
        player.jumpPhase = 'falling';
    } else {
        player.jumpPhase = 'falling'; // Jump complete, waiting for landing
    }
    
    // Calculate Y position based on phase
    const apexY = isShortNow ? -1 : -2; // Apex height
    
    if (player.jumpPhase === 'rising') {
        // Linear rise: Y goes from 0 to apexY over riseTime
        const t = player.jumpTime / riseTimeNow;
        player.y = player.jumpStartY + apexY * t;
        player.vy = apexY / riseTimeNow; // Constant rise velocity
    } else if (player.jumpPhase === 'apex') {
        // Hold at apex
        player.y = player.jumpStartY + apexY;
        player.vy = 0;
    } else { // falling
        // Linear fall: Y goes from apexY to 0 over fallTime
        const fallElapsed = player.jumpTime - riseTimeNow - apexTime;
        const t = Math.min(fallElapsed / fallTimeNow, 1);
        player.y = player.jumpStartY + apexY * (1 - t);
        player.vy = -apexY / fallTimeNow; // Constant fall velocity (positive)
    }

    // Calculate X position based on constant horizontal velocity
    // For opposite direction jumps, X movement starts after turn completes (at 50% of rise time)
    const turnDelayRatio = 0.5; // Turn completes at 50% of rise time (frame 1.5 for 3-frame jump)
    const turnCompleteTime = riseTimeNow * turnDelayRatio;

    if (player.jumpDx !== 0) {
        // Check if this is an opposite direction jump (turn during rise)
        // Opposite direction: jumpDx > 0 but started facing left, or jumpDx < 0 but started facing right
        const isOppositeDirectionJump = (player.jumpDx > 0 && player.jumpStartDirection === -1) ||
                                        (player.jumpDx < 0 && player.jumpStartDirection === 1);

        if (isOppositeDirectionJump && player.jumpTime < turnCompleteTime) {
            // Turn phase: X doesn't move until turn completes
            player.x = player.jumpStartX;
            player.vx = 0;
        } else {
            // Normal horizontal movement (or after turn complete)
            // For opposite direction jumps, subtract the turn delay time from calculation
            const effectiveTime = isOppositeDirectionJump
                ? player.jumpTime - turnCompleteTime
                : player.jumpTime;
            player.x = player.jumpStartX + player.jumpVx * effectiveTime;
            player.vx = player.jumpVx;
        }
    } else {
        player.vx = 0;
    }

    // Handle direction during jump
    if (player.jumpDx === 0) {
        // Vertical jump in place - check if we need to turn
        // Determine intended direction based on input at jump start
        const intendedRight = player.jumpDx > 0 || (player.jumpDx === 0 && right && !left);
        const intendedLeft = player.jumpDx < 0 || (player.jumpDx === 0 && left && !right);

        if (intendedRight && player.direction === -1) {
            // Turn in place - turn during first part of rise
            if (player.jumpTime >= riseTimeNow * 0.3) player.direction = 1;
        } else if (intendedLeft && player.direction === 1) {
            // Turn in place - turn during first part of rise
            if (player.jumpTime >= riseTimeNow * 0.3) player.direction = -1;
        }
    } else if (player.jumpDx > 0) {
        player.direction = 1; // Moving right
    } else if (player.jumpDx < 0) {
        player.direction = -1; // Moving left
    }
}

// --- Resolve Collisions ---
function resolveCollisions() {
    // For jump mode, trajectory handles all position updates
    // Only check for landing
    if (player.mode === 'jump') {
        if (checkCollision(player.x, player.y + 0.01)) {
            // Landed
            const wasInAir = !player.onGround;
            player.onGround = true;
            
            const slipTile = getTile(player.x + 0.5, player.y - 0.01);
            player.overSlippery = isSlippery(slipTile);
            
            // Snap feet to floor
            player.y = Math.floor(player.y);
            
            if (wasInAir && player.jumpStartY !== null) {
                player.justLanded = true;
            }
            
            // End jump mode
            player.mode = 'normal';
            player.jumpType = null;
            player.jumpPhase = null;
            player.jumpTime = 0;
            
            player.justLandedFrame = true;
            keyTimers.ArrowUp = 0;
            
            const checkX = player.x + player.width / 2;
            const checkY = player.y - 5.5;
            player.isLowCeiling = isSolid(getTile(checkX, checkY), checkX, checkY);
        }
        return; // Skip all other collision handling for jump mode
    }
    
    // Horizontal collision for non-jump modes
    let nextX = player.x + player.vx;
    if (checkCollision(nextX, player.y)) {
        player.vx = 0;
    } else {
        player.x = nextX;
    }
    
    // Normal vertical collision for non-jump modes
    let nextY = player.y + player.vy;
    if (checkCollision(player.x, nextY)) {
        if (player.vy > 0) { // Landing
            const wasInAir = !player.onGround;
            player.onGround = true;

            const slipTile = getTile(player.x + 0.5, player.y - 0.01);
            player.overSlippery = isSlippery(slipTile);

            // Snap feet to floor
            player.y = Math.floor(nextY);

            if (wasInAir && player.jumpStartY !== null) {
                player.justLanded = true;
            }

            // End jump/fall mode
            if (player.mode === 'jump' || player.mode === 'fall') {
                player.mode = 'normal';
                player.jumpType = null;
                player.jumpPhase = null;
                player.jumpTime = 0;
            }

            player.justLandedFrame = true;
            keyTimers.ArrowUp = 0;

            const checkX = player.x + player.width / 2;
            const checkY = player.y - 5.5;
            player.isLowCeiling = isSolid(getTile(checkX, checkY), checkX, checkY);
        } else if (player.vy < 0) { // Hit head
            player.vy = 0;
            player.y = Math.ceil(player.y);
            if (player.mode === 'jump') {
                player.jumpPhase = 'falling';
            }
        }
        player.vy = 0;
    } else {
        player.justLandedFrame = false;
        player.y = nextY;
    }
}

// --- Update Legacy Flags ---
function updateLegacyFlags() {
    // Keep legacy flags in sync with new mode system
    if (player.mode === 'jump' || player.mode === 'fall') {
        player.onGround = false;
    }
    if (player.mode === 'rope') {
        player.climbing = true;
    }
}

// --- Map Transition System ---
function checkMapTransitions() {
    if (!currentMap?.metadata?.transitions) return;
    
    const playerCenterX = Math.floor(player.x + player.width / 2);
    const playerFeetY = Math.floor(player.y);
    
    for (const transition of currentMap.metadata.transitions) {
        const cond = transition.condition;
        
        if (cond.type === 'portal') {
            // Check if player is standing on the portal tile
            if (playerCenterX === cond.x && playerFeetY === cond.y) {
                transitionToMap(transition.targetMap, transition.targetSpawn);
                break;
            }
        }
        if (cond.type === 'openedDoor') {
            // Check if player is standing within the door active area
            if (playerCenterX >= cond.x-1 && playerCenterX <= cond.x+1 && playerFeetY >= cond.y-2 && playerFeetY <= cond.y) {
                // Check if Up arrow is pressed and held for the delay period
                if (keys.ArrowUp && keyTimers.ArrowUp >= keyDelay) {
                    // Mark player as in door zone and store the transition
                    player.inDoorZone = true;
                    player.doorTransition = transition;
                    break;
                }
            } else {
                // Player left the door zone, reset state
                player.inDoorZone = false;
                player.doorTransition = null;
            }
        }
        // Add more condition types here (e.g., 'item', 'enemyDefeated', 'position')
    }
}

function transitionToMap(targetMapName, targetSpawn) {
    const mapInfo = loadMap(targetMapName);
    if (!mapInfo) {
        console.error(`Cannot transition to "${targetMapName}": map not found!`);
        return;
    }
    
    console.log(`Transitioning from "${currentMap.name}" to "${targetMapName}"`);
    initializeMap(targetMapName, targetSpawn);
}

function checkCollision(targetX, targetY) {
    const eps = 0.05;
    const left = targetX + eps;
    const right = targetX + player.width - eps;

    // Loop vertically to check Head, Body, and Legs for collisions
    // We check every 0.99 tiles to ensure we don't skip over a block
    for(let h = 0.01; h <= player.height; h += 0.99) {
        let checkY = targetY - h - 1; // getTile uses top-left corner, so subtract 1
        if (isSolid(getTile(left, checkY), left, checkY) || isSolid(getTile(right, checkY), right, checkY)) {
            return true;
        }
    }

    return false;
}

// --- Rendering ---
function draw() {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Press Start 2P is naturally very wide, almost square.
    ctx.font = `${TILE_HEIGHT}px "Press Start 2P", monospace`;
    ctx.textBaseline = 'top';

    // Camera Logic
    // Horizontal camera always follows player
    // camX, camY represent the top-left corner of the viewport in world coordinates
    const camX = player.x - (VIEW_COLS / 2) + 1.5; // +1.5 is due to original zeliard game has even VIEW_COLS, consider to increase VIEW_COLS to 29

    // Vertical camera logic - mode-based
    const playerCenterY = player.y - (player.normalHeight / 2);
    if (!window.camY) window.camY = playerCenterY - (VIEW_ROWS / 2) - 2;

    // Update camera based on mode
    switch (player.mode) {
        case 'rope':
        case 'fall':
            // Camera follows player vertically
            window.camY = playerCenterY - (VIEW_ROWS / 2) - 2;
            break;
            
        case 'jump':
            // Rising phase: camera static
            // Falling phase below start: camera follows
            if (player.jumpPhase === 'falling' && player.y > player.jumpStartY) {
                window.camY = playerCenterY - (VIEW_ROWS / 2) - 2;
            }
            break;
            
        case 'normal':
        case 'squat':
        case 'move':
        default:
            // Camera static vertically (only follows on landing)
            break;
    }
    
    // Just landed from a jump (to handle landing on higher ground)
    if (player.justLanded) {
        window.camY = playerCenterY - (VIEW_ROWS / 2) - 2;
        player.justLanded = false;
        player.jumpStartY = null;
    }
    
    // Reset jumpStartY when on ground
    if (player.onGround) {
        player.jumpStartY = null;
    }

    const camY = window.camY - 1;

    // Draw Map
    for (let ry = 0; ry < VIEW_ROWS; ry++) {
        for (let rx = 0; rx < VIEW_COLS; rx++) {
            const mapX = rx + Math.floor(camX);
            const mapY = ry + Math.floor(camY);
            const char = getTile(mapX, mapY);

            // Check if this is an empty tile under a portal (left/right columns, 4 rows down)
            let isUnderPortal = false;
            if (char === ' ') {
                // Check if above us (1-4 rows) there's a portal in the same column or adjacent columns
                for (let checkRow = 1; checkRow <= 4; checkRow++) {
                    const checkY = mapY - checkRow;
                    const centerChar = getTile(mapX, checkY);
                    if (isPortalEdge(centerChar, mapX, checkY)) {
                        isUnderPortal = true;
                        break;
                    }
                }
            }

            const displayChar = isUnderPortal ? 'П' : char;
            if (displayChar === ' ') continue;

            if (isMarkedPortal(char, mapX, mapY) || isUnderPortal) ctx.fillStyle = '#f0f';
            else if (isSlippery(char)) ctx.fillStyle = '#0ff';
            else if (isSolid(char, mapX, mapY)) ctx.fillStyle = '#aaa';
            else if (isRope(char)) ctx.fillStyle = '#d60';
            else if (isDecoration(char)) ctx.fillStyle = '#555'; // non-solid decorations

            ctx.fillText(displayChar, rx * TILE_WIDTH, ry * TILE_HEIGHT);
        }
    }

    // Draw Hero (3 Vertical Characters in normal mode, 2 in squat mode)
    ctx.fillStyle = '#0f0';
    const screenX = (player.x - camX) * TILE_WIDTH;
    const screenY = (player.y - camY) * TILE_HEIGHT;

    if (player.squatting) {
        // Squat mode: 2 characters
        ctx.fillText(player.direction == 1 ? 'ó' : 'ò', screenX + TILE_WIDTH * 0.5, screenY - TILE_HEIGHT * 2.5);
        ctx.fillText('A', screenX + TILE_WIDTH * 0.5, screenY - TILE_HEIGHT * 1.5);
    } else {
        // Normal mode: 3 characters
        ctx.fillText(player.direction == 0 ? 'ŏ' : (player.direction == 1 ? 'ó' : 'ò'), screenX + TILE_WIDTH * 0.5, screenY - TILE_HEIGHT * 3.5);
        ctx.fillText(player.direction == 0 ? '+' : (player.direction == 1 ? ')' : '('), screenX + TILE_WIDTH * 0.5, screenY - TILE_HEIGHT * 2.5);
        ctx.fillText('Λ', screenX + TILE_WIDTH * 0.5, screenY - TILE_HEIGHT * 1.5);
    }

    initLifeBar();

    updateElementText('currentMapName', metadata?.name);
    updateElementText('gold', player.gold);
    updateElementText('almas', player.almas);

    updateElementText('activeSwordSlot', player.currentSword.char);

    updateElementText('activeShieldSlot', player.currentShield);
    updateElementText('shieldHp', player.currentShieldHp);


    // Update debug info in HTML (use 1/0 instead of true/false)
    document.getElementById('debug')
        .innerHTML = `Debug:<br>
            FPS: ${fps}<br>
            mode: ${player.mode}<br>
            jumpType: ${player.jumpType || '-'}<br>
            jumpPhase: ${player.jumpPhase || '-'}<br>
            jumpTime: ${(player.jumpTime || 0).toFixed(2)}s<br>
            onGround: ${player.onGround ? 1 : 0}<br>
            squatting: ${player.squatting ? 1 : 0}<br>
            jumpStartY: ${player.jumpStartY === null ? "null" : player.jumpStartY.toFixed(3)}<br>
            isLowCeiling: ${player.isLowCeiling ? 1 : 0}<br>
            slippery: ${player.overSlippery ? 1 : 0}<br>
            climbing: ${player.climbing ? 1 : 0}<br>
            direction: ${player.direction}<br>
            x: ${player.x.toFixed(3)}<br>
            y: ${player.y.toFixed(3)}<br>
            vx: ${player.vx.toFixed(3)}<br>
            vy: ${player.vy.toFixed(3)}`;
}

// --- Debug: slow down to ~10 FPS ---
// const targetFPS = 20;
// const frameDelay = 1000 / targetFPS;
// let lastFrameTime = 0;

function loop(timestamp) {
    const dt = timestamp - lastTimestamp;
    lastTimestamp = timestamp;
    if (dt > 0) {
        fps = Math.round(1000 / dt);
    }

    // Skip frames to achieve target FPS
    // if (timestamp - lastFrameTime < frameDelay) {
    //     requestAnimationFrame(loop);
    //     return;
    // }
    // lastFrameTime = timestamp;

    update(); //updates the world state
    draw(); //draws the current world state
    requestAnimationFrame(loop); // syncs with display refresh rate
}

function saveGame() {
    const gameState = {
        player: {
            x: player.x,
            y: player.y,
            direction: player.direction,
            // add other stats like health/inventory here
        },
        // If your map changes (broken blocks, etc.), save it too:
        // map: map 
    };
    
    localStorage.setItem('zeliard_save_01', JSON.stringify(gameState));
    console.log("Game Saved to LocalStorage!");
}

function loadGame() {
    const savedData = localStorage.getItem('zeliard_save_01');
    if (!savedData) {
        console.log("No save file found.");
        return;
    }

    const data = JSON.parse(savedData);
    
    // Restore player state
    Object.assign(player, data.player);
    
    // If you saved the map:
    // map = data.map;

    console.log("Game Loaded!");
}

function exportSave() {
    const gameState = { player }; // Simplify for example
    const dataStr = JSON.stringify(gameState, null, 2); // Pretty print
    const blob = new Blob([dataStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = "zeliard_save.json";
    link.click();
    
    URL.revokeObjectURL(url);
}

// Add this to your HTML: <input type="file" id="fileInput" style="display:none">
function importSave(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
        const data = JSON.parse(e.target.result);
        Object.assign(player, data.player);
        console.log("File Imported!");
    };
    reader.readAsText(file);
}
// Trigger it via a button:
// document.getElementById('fileInput').click();

requestAnimationFrame(loop);

/*
Modes:
    1. Normal - on ground, not moving
    2. Squat - on ground, not moving, camera not moving
    3. Jump - starts on ground at y0, (can have vx != 0). 
        y decreases until 2 tiles up, then starts falling (camera not follows).
        If collision with ground from above at y <= y0 while vy > 0 (above start position), end the jump and center camera.
        If y > y0 (below start position), camera starts following player down (falling the pit).
        In the rising phase of the jump (vy <= 0), if hero crosses the rope and presses Climb (up arrow), 
          jump mode ends and rope mode starts, camera centered on player.
    4. Rope - on ground, if rope appears at the head, press Climb (rope mode starts). 
        Camera follows.
        If hero moves off the rope (left/right), rope mode ends and fall starts. 
        If another rope appears, hero hangs on rope and rope mode starts.
    5. Move - on ground. If falls off a ledge, fall mode starts. Camera follows.
        When stop moving (key released), X coordinate is snapped to the nearest tile (player.x = floor(player.x+0.5)).
*/

/*
Todo: 
1. Jumping and hanging on rope:
    Rope has different sections - knots '"' and plain rope '!'. 
    If hero head is over a knot, hanging is possible, no matter what is under hero feet. 
    If head is over plain rope, hanging is only possible if there is any rope at hero feet.
    When side-jumping, it should not be possible to hang on rope.
    Hanging on rope is possible within deltaX=-1..1 range, but only if hero directed towards the rope (then x centers on rope).
2. Falling off rope: camera should center on player.
3. When walking off ledge towards rope over single space, hero should hang on rope automatically, 2 tiles down.
    The same is for walking off rope towards another rope over single space - hero should hang on rope automatically, 2 tiles down.
    Walking off ledge (o means hero feet):
      oo
    ### o (falling vertically)
        o (if hang rope condition is met, then hang, feet at this position)

    Low jump traectory (left+up):
             oo
            o  o
           o ####
          o 
         o  

    High jump traectory (left+up):
              oo
             o  o
            o    o
           o ######
          o 
         o  

    High jump opposite direction traectory (right+up):
             oo
            o  o
           <o   o
            ######

4. Jumps should depend on hero direction. 
    Short jump in the same direction => dx=3
    Long jump in the same direction => dx=5
    Long jump in the opposite direction => dx=4
    Short jump in the opposite direction => dx=0 (just jump up and turn around)
    When on ground, short pressing left/right should just change direction, x-coord should not change.
    When on ground, long pressing left/right should change direction, and then start moving.
    When falling, pressing left/right should change direction immediately (even several times per flight).
5. Simultaneous keypresses and resulting modes:
    Up while standing on ground: start measuring time, checking low ceiling and over slippery.
     a. keyTimers.ArrowUp < keyDelay: not moving up, waiting.
     b. keyTimers.ArrowUp >= keyDelay: starting low jump mode, waiting for key release.
        If lowCeiling or overSlippery, stay in low jump mode.
        Otherwise:
     c. keyTimers.ArrowUp >= 5*keyDelay: starting high jump mode (note we are already above the ground), waiting for key release.
*/
