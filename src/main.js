/**
 * main.js
 * Phaser 3 entry point.
 *
 * Scene registration order matters: the FIRST scene in the array starts automatically.
 *   Phase 2+:  CommandView  (primary game screen)
 *   Utility:   BootScene    (Phase 1 diagnostic — accessible via DEBUG VIEW button)
 *
 * Future scenes to add here:
 *   ResearchTree, MissionOps, CouncilSession, SimulationBattle
 */

import Phaser from 'phaser';
import { CommandView }    from './scenes/CommandView.js';
import { BootScene }      from './scenes/BootScene.js';
import { CouncilSession } from './scenes/CouncilSession.js';

const config = {
  type:            Phaser.AUTO,
  width:           1280,
  height:          720,
  parent:          'game-container',
  backgroundColor: '#0d1b2a',
  scene:           [CommandView, BootScene, CouncilSession],  // CommandView starts first
  scale: {
    mode:         Phaser.Scale.FIT,
    autoCenter:   Phaser.Scale.CENTER_BOTH
  }
};

new Phaser.Game(config);
