#!/usr/bin/env node

const {
  attachConsoleCapture,
  createLogger,
  evalTJS,
  finishBrowser,
  getEngineSnapshot,
  headed,
  launchBrowser,
  parseTjsTable,
  waitForEngine,
  writeJson,
} = require('./diag_survey_common');

const ARTIFACT = '/tmp/krkr-motion-state-summary.json';
const CONSOLE_PATTERN = /\[HACK-P0\]|\[STUB-P1\]|\[PLUGIN-|\[emoteplayer\]|\[HTTP-RANGE\]|Motion|PAGE_ERROR|TJS-(?:THROW|EXCEPTION)|Member.*does not exist/i;
function parseGroupFilters(argv) {
  const groups = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--group' && i + 1 < argv.length) {
      groups.push(...String(argv[++i]).split(',').filter(Boolean));
    } else if (arg.startsWith('--group=')) {
      groups.push(...arg.slice('--group='.length).split(',').filter(Boolean));
    }
  }
  return [...new Set(groups)];
}
const SELECTED_GROUPS = parseGroupFilters(process.argv.slice(2));
const SELECTED_GROUP_SET = new Set(SELECTED_GROUPS);

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

function near(value, expected, epsilon = 0.0001) {
  return Math.abs(num(value) - expected) <= epsilon;
}

function truthyHit(value) {
  const text = String(value);
  return text === '1' || text.startsWith('(object ');
}

function frontObjectValue(values) {
  const primary = String(values.object || '');
  if (primary && !primary.startsWith('(object ')) return primary;
  const fallback = String(values.firstCandidateObject || values.hitAreaObject || values.name || '');
  return fallback || primary;
}

function frontObjectPathValue(values) {
  const primary = String(values.objectPath || '');
  if (primary && primary !== 'void') return primary;
  const object = frontObjectValue(values);
  return object && object !== 'void' ? object : primary;
}

function pairNear(value, expectedA, expectedB, epsilon = 0.0001) {
  const parts = String(value).split(',');
  return parts.length === 2 && near(parts[0], expectedA, epsilon) && near(parts[1], expectedB, epsilon);
}

const MOTION_GROUPS = [
  {
    name: 'plugin',
    requiredSteps: ['plugin'],
    validate: byStep => {
      const row = byStep.plugin;
      return !!row && row.values.linked === '1' && row.values.motionType === 'Object';
    },
  },
  {
    name: 'resource',
    requiredSteps: [
      'resource.load',
      'resource.manager',
      'resource.dump.title',
      'resource.dump.main',
      'resource.dump.config',
      'resource.dump.save_ui',
      'resource.dump.extra',
    ],
    validate: byStep => {
      const load = byStep['resource.load'];
      const manager = byStep['resource.manager'];
      if (!load || !manager) return false;
      if (load.values.valid !== '1' || load.values.parsed !== '1') return false;
      if (Number(manager.values.modelCount) < 1) return false;
      return ['title', 'main', 'config', 'save_ui', 'extra'].every(label => {
        const row = byStep[`resource.dump.${label}`];
        return row && row.values.valid === '1' && row.values.parsed === '1';
      });
    },
  },
  {
    name: 'resource.objectGraph',
    requiredSteps: [
      'resource.objectGraph.title',
      'resource.objectGraph.main',
      'resource.objectGraph.config',
      'resource.objectGraph.save_ui',
      'resource.objectGraph.extra',
    ],
    validate: byStep => {
      const labels = ['title', 'main', 'config', 'save_ui', 'extra'];
      return labels.every(label => {
        const row = byStep[`resource.objectGraph.${label}`];
        if (!row) return false;
        const values = row.values;
        if (values.valid !== '1' || values.parsed !== '1') return false;
        if (values.graphBuilt !== '1') return false;
        if (Number(values.objectCount) <= 0) return false;
        if (Number(values.motionCount) <= 0) return false;
        if (Number(values.nodeCount) <= 0) return false;
        if (Number(values.layoutCount) <= 0) return false;
        if (Number(values.sourceIconCount) <= 0) return false;
        if (Number(values.sourceKeysUsedCount) <= 0) return false;
        if (Number(values.sourceKeysUnresolvedCount) !== 0) return false;
        if (Number(values.layoutWithObjectCount) <= 0) return false;
        if (Number(values.layoutWithMotionCount) <= 0) return false;
        if (Number(values.layoutWithSourceKeyCount) <= 0) return false;
        if (Number(values.renderMethodCount) <= 0) return false;
        if (Number(values.renderMethodWithSourceKeyCount) <= 0) return false;
        const refCount = Number(values.motionRefCount);
        const resolvedRefs = Number(values.resolvedMotionRefCount);
        const externalRefs = Number(values.externalMotionRefCount);
        const unresolvedRefs = Number(values.unresolvedMotionRefCount);
        if (!Number.isFinite(refCount) || !Number.isFinite(resolvedRefs) ||
            !Number.isFinite(externalRefs) || !Number.isFinite(unresolvedRefs)) return false;
        if (resolvedRefs + externalRefs !== refCount) return false;
        if (unresolvedRefs !== externalRefs) return false;
        if (values.firstSourceKey === 'void') return false;
        if (values.firstRenderMethod === 'void') return false;
        return true;
      });
    },
  },
  {
    name: 'layout',
    requiredSteps: [
      'layout.hit.title.bt_start',
      'layout.hit.title.bt_load',
      'layout.hit.title.bt_extra',
      'layout.hit.title.bt_config',
      'layout.hit.title.bt_exit',
      'layout.hit.main.bt_system',
      'layout.hit.main.bt_hold_off',
      'layout.hit.main.bt_save',
      'layout.hit.main.bt_load',
      'layout.hit.main.bt_qsave',
      'layout.hit.main.bt_qload',
    ],
    validate: byStep => {
      const checks = [
        ['layout.hit.title.bt_start', row => row.values.getter === '1' && truthyHit(row.values.hitStart) && row.values.hitMiss === '0'],
        ['layout.hit.title.bt_load', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.title.bt_extra', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.title.bt_config', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.title.bt_exit', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.main.bt_system', row => row.values.getter === '1' && truthyHit(row.values.hitSystem) && row.values.hitSave === '0'],
        ['layout.hit.main.bt_hold_off', row => row.values.getter === '1' && truthyHit(row.values.hitHold)],
        ['layout.hit.main.bt_save', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.main.bt_load', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.main.bt_qsave', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
        ['layout.hit.main.bt_qload', row => row.values.getter === '1' && truthyHit(row.values.hit) && row.values.miss === '0'],
      ];
      return checks.every(([step, predicate]) => {
        const row = byStep[step];
        return row && predicate(row);
      });
    },
  },
  {
    name: 'player.state',
    requiredSteps: [
      'player.initial',
      'player.afterPlay',
      'player.afterProgress16',
      'player.afterProgressToEnd',
      'player.afterStop',
    ],
    validate: byStep => {
      const afterPlay = byStep['player.afterPlay'];
      const afterProgressToEnd = byStep['player.afterProgressToEnd'];
      const afterStop = byStep['player.afterStop'];
      return !!afterPlay &&
        !!afterProgressToEnd &&
        !!afterStop &&
        afterPlay.values.playing === '1' &&
        afterProgressToEnd.values.playing === '0' &&
        afterStop.values.playing === '0';
    },
  },
  {
    name: 'player.variable',
    requiredSteps: ['player.variable.semantic'],
    validate: byStep => {
      const row = byStep['player.variable.semantic'];
      return !!row &&
        near(row.values.value, 9) &&
        near(row.values.min, -1) &&
        near(row.values.max, 9);
    },
  },
  {
    name: 'player.timeline',
    requiredSteps: ['player.timeline.semantic'],
    validate: byStep => {
      const row = byStep['player.timeline.semantic'];
      return !!row &&
        row.values.playingAny === '1' &&
        row.values.playingNamed === '1' &&
        Number(row.values.infoCount) >= 1 &&
        row.values.afterStop === '0' &&
        row.values.afterFadeIn === '1' &&
        row.values.afterFadeOut === '0';
    },
  },
  {
    name: 'player.runtime',
    requiredSteps: ['player.runtime.semantic'],
    validate: byStep => {
      const row = byStep['player.runtime.semantic'];
      return !!row &&
        pairNear(row.values.coord, 12, 34) &&
        pairNear(row.values.gravity, 7, 8) &&
        pairNear(row.values.physicsWind, 9, 10) &&
        row.values.affineTx === '5' &&
        Number(row.values.outerCount) >= 1 &&
        Number(row.values.assignedOuterCount) >= 1 &&
        pairNear(row.values.assignedCoord, 12, 34);
    },
  },
  {
    name: 'player.serialize',
    requiredSteps: ['player.serialize.semantic'],
    validate: byStep => {
      const row = byStep['player.serialize.semantic'];
      return !!row &&
        near(row.values.variable, 3) &&
        row.values.timelinePlaying === '1' &&
        near(row.values.timelineBlend, 0.25);
    },
  },
  {
    name: 'player.identity',
    requiredSteps: ['player.identity.semantic'],
    validate: byStep => {
      const row = byStep['player.identity.semantic'];
      return !!row &&
        row.values.slotGetter === '1' &&
        row.values.motionType === 'Object' &&
        row.values.shapeType === 'Object' &&
        row.values.directMotionVariableGetter === '1' &&
        row.values.missingGetter === '1' &&
        near(row.values.directValue, 6.25) &&
        row.values.assignedGetter === '1';
    },
  },
  {
    name: 'player.motionLifecycle',
    requiredSteps: ['player.motionLifecycle.semantic'],
    validate: byStep => {
      const row = byStep['player.motionLifecycle.semantic'];
      return !!row &&
        row.values.startPlaying === '1' &&
        row.values.startMotionPlaying === '1' &&
        row.values.startCheckStop === '0' &&
        row.values.endPlaying === '0' &&
        row.values.endAllplaying === '0' &&
        row.values.endMotionPlaying === '0' &&
        row.values.endCheckStop === '1' &&
        row.values.endCommandCount1 === '1' &&
        row.values.endCommandType1 === 'stop' &&
        row.values.endCommandCount2 === '0' &&
        row.values.stopCheckStop === '1' &&
        row.values.stopCommandCount === '1';
    },
  },
  {
    name: 'player.scriptCompat',
    requiredSteps: ['player.scriptCompat.semantic'],
    validate: byStep => {
      const row = byStep['player.scriptCompat.semantic'];
      return !!row &&
        row.values.tryMissingMotionPlaying === '0' &&
        row.values.missingMemberFallback === '1' &&
        row.values.commandStopSeen === '1' &&
        row.values.commandCleared === '1' &&
        row.values.stopCount === '1' &&
        row.values.finalSelfMotionPlaying === '0' &&
        row.values.finalPlayerPlaying === '0' &&
        near(row.values.cachedVariable, 4.5);
    },
  },
  {
    name: 'player.rendererFrontState',
    requiredSteps: [
      'resource.rendererPrep.title',
      'player.rendererFrontState.beforeDraw',
      'player.rendererFrontState.resolveFrontHit',
      'player.rendererFrontState.afterFirstDraw',
      'player.rendererFrontState.afterCacheDraw',
      'player.rendererFrontState.rendererCommandSample',
      'player.rendererFrontState.rendererConsumer',
      'player.rendererFrontState.rendererUploadPrep',
      'player.rendererFrontState.rendererShadowDraw',
      'player.rendererFrontState.rendererOffscreenDraw',
      'player.rendererFrontState.rendererDiagnosticBridge',
      'player.rendererFrontState.timeSemantics',
      'player.rendererFrontState.limitSemantics',
      'player.rendererFrontState.renderMethodSemantics',
      'player.rendererFrontState.affineFrontMesh',
      'player.rendererFrontState.meshDeformation',
    ],
    validate: byStep => {
      const prep = byStep['resource.rendererPrep.title'];
      const before = byStep['player.rendererFrontState.beforeDraw'];
      const resolve = byStep['player.rendererFrontState.resolveFrontHit'];
      const afterFirst = byStep['player.rendererFrontState.afterFirstDraw'];
      const afterCache = byStep['player.rendererFrontState.afterCacheDraw'];
      const cmdSample = byStep['player.rendererFrontState.rendererCommandSample'];
      const consumer = byStep['player.rendererFrontState.rendererConsumer'];
      return !!prep &&
        !!before &&
        !!resolve &&
        !!afterFirst &&
        !!afterCache &&
        prep.values.meshPrepared === '1' &&
        Number(prep.values.layoutCount) > 0 &&
        Number(prep.values.drawItemCount) > 0 &&
        Number(prep.values.estimatedVertexCount) > 0 &&
        before.values.meshPrepared === '1' &&
        near(before.values.meshDivisionRatio, 2) &&
        before.values.meshDivision === '2' &&
        Number(before.values.frontDrawItemCount) > 0 &&
        Number(before.values.frontMeshCellCount) > 0 &&
        Number(before.values.frontHitShapeCount) > 0 &&
        Number(before.values.surfaceCount) > 0 &&
        Number(before.values.itemWithSurfaceCount) > 0 &&
        Number(before.values.surfaceCount) >= Number(before.values.itemWithSurfaceCount) &&
        Number(before.values.renderMethodSurfaceCount) === Number(before.values.surfaceCount) &&
        Number(before.values.frontDrawItemCount) < Number(before.values.layoutCount) &&
        Number(before.values.frontHitShapeCount) < Number(before.values.layoutCount) &&
        Number(before.values.frontObjectStateCount) > 0 &&
        Number(before.values.frontHitObjectStateCount) > 0 &&
        Number(before.values.frontDrawItemsCount) === Number(before.values.frontDrawItemCount) &&
        Number(before.values.frontObjectStatesCount) === Number(before.values.frontObjectStateCount) &&
        Number(before.values.frontMeshCellsCount) === Number(before.values.frontMeshCellCount) &&
        Number(before.values.frontHitShapesCount) === Number(before.values.frontHitShapeCount) &&
        Number(before.values.frontHitObjectStatesCount) === Number(before.values.frontHitObjectStateCount) &&
        Number(before.values.frontObjectStateCount) <= Number(before.values.frontDrawItemCount) &&
        Number(before.values.frontHitObjectStateCount) <= Number(before.values.frontHitShapeCount) &&
        Number(before.values.frontMeshCellCount) === Number(before.values.frontDrawItemCount) * 4 &&
        Number(before.values.prepFrontDrawItemCount) === Number(before.values.frontDrawItemCount) &&
        Number(before.values.prepFrontMeshCellCount) === Number(before.values.frontMeshCellCount) &&
        Number(before.values.prepFrontHitShapeCount) === Number(before.values.frontHitShapeCount) &&
        Number(before.values.prepFrontObjectStateCount) === Number(before.values.frontObjectStateCount) &&
        Number(before.values.prepFrontHitObjectStateCount) === Number(before.values.frontHitObjectStateCount) &&
        before.values.firstDrawItem !== 'void' &&
        before.values.firstMeshCell !== 'void' &&
        before.values.firstHitShapeType === 'rect' &&
        before.values.firstDrawItemObject !== 'void' &&
        before.values.firstDrawItemObjectPath !== 'void' &&
        before.values.firstDrawItemState !== 'void' &&
        before.values.firstDrawItemStateClass !== 'void' &&
        before.values.firstDrawItemStateGroup !== 'void' &&
        before.values.firstDrawItemStatePath !== 'void' &&
        before.values.firstDrawItemPart !== 'void' &&
        before.values.firstDrawItemRole !== 'void' &&
        before.values.firstDrawItemProxy === '0' &&
        Number(before.values.firstDrawItemQuadCount) > 0 &&
        Number(before.values.firstDrawItemVertexCount) > 0 &&
        Number(before.values.firstDrawItemIndexCount) > 0 &&
        before.values.firstDrawItemMeshDivision === '2' &&
        Number(before.values.firstDrawItemCellCount) === Number(before.values.firstDrawItemQuadCount) &&
        before.values.firstDrawItemFirstCellIndex === '0' &&
        Number(before.values.drawOrderCount) > 0 &&
        Number(before.values.drawOrderCount) === Number(before.values.frontDrawItemCount) &&
        before.values.drawOrderFirst !== 'void' &&
        !isNaN(Number(before.values.drawOrderFirst)) &&
        before.values.firstHitShapeAlphaThreshold !== 'void' &&
        !isNaN(Number(before.values.firstHitShapeAlphaThreshold)) &&
        before.values.firstDrawItemV0x !== 'void' &&
        before.values.firstDrawItemV0y !== 'void' &&
        before.values.firstHitShapeObject !== 'void' &&
        before.values.firstHitShapeObjectPath !== 'void' &&
        before.values.firstHitShapeState !== 'void' &&
        before.values.firstHitShapeStateClass !== 'void' &&
        before.values.firstHitShapeStateGroup !== 'void' &&
        before.values.firstHitShapeStatePath !== 'void' &&
        before.values.firstHitShapePart !== 'void' &&
        before.values.firstHitShapeRole !== 'void' &&
        before.values.firstHitShapeProxy === '0' &&
        before.values.firstHitShapeVertexCount === '4' &&
        before.values.firstHitShapeV0x !== 'void' &&
        before.values.firstHitShapeV0y !== 'void' &&
        before.values.firstMeshCellV0x !== 'void' &&
        before.values.firstMeshCellV0y !== 'void' &&
        before.values.firstMeshCellUv0x !== 'void' &&
        before.values.firstMeshCellUv0y !== 'void' &&
        before.values.firstMeshCellUv2x !== 'void' &&
        before.values.firstMeshCellUv2y !== 'void' &&
        before.values.firstMeshCellAlphaAllEqual === '1' &&
        !isNaN(Number(before.values.firstMeshCellAlphaVal)) &&
        Number(before.values.firstMeshCellAlphaVal) > 0 &&
        (function() {
          var u0 = Number(before.values.firstMeshCellUv0x);
          var v0 = Number(before.values.firstMeshCellUv0y);
          var u2 = Number(before.values.firstMeshCellUv2x);
          var v2 = Number(before.values.firstMeshCellUv2y);
          return u0 >= 0 && v0 >= 0 && u2 <= 1 && v2 <= 1 && u2 > u0 && v2 > v0;
        })() &&
        (function() {
          var uv1x = Number(before.values.firstMeshCellUv1x);
          var uv1y = Number(before.values.firstMeshCellUv1y);
          var sc_u0x = Number(before.values.secondMeshCellUv0x);
          var sc_u0y = Number(before.values.secondMeshCellUv0y);
          return Math.abs(uv1x - sc_u0x) <= 0.001 &&
            Math.abs(uv1y - sc_u0y) <= 0.001 &&
            before.values.secondMeshCellGridX === '1' &&
            before.values.secondMeshCellGridY === '0';
        })() &&
        before.values.semanticDrawItem !== 'void' &&
        before.values.semanticDrawItemObject !== 'void' &&
        before.values.semanticDrawItemStateClass !== 'void' &&
        before.values.semanticDrawItemPart !== 'void' &&
        before.values.semanticDrawItemRole !== 'void' &&
        before.values.semanticHitShape !== 'void' &&
        before.values.semanticHitShapeObject !== 'void' &&
        before.values.semanticHitShapeStateClass !== 'void' &&
        before.values.semanticHitShapePart !== 'void' &&
        before.values.semanticHitShapeRole !== 'void' &&
        ['0', '1'].includes(before.values.semanticHitShapeInteractive) &&
        ['0', '1'].includes(before.values.semanticDrawItemInteractive) &&
        ['press', 'hover', 'active', 'inactive', 'passive'].includes(before.values.firstDrawItemStateClass) &&
        ['press', 'hover', 'active'].includes(before.values.semanticHitShapeStateClass) &&
        ['control', 'hit-area', 'visual'].includes(before.values.firstDrawItemRole) &&
        ['control', 'hit-area'].includes(before.values.semanticHitShapeRole) &&
        before.values.firstObjectState !== 'void' &&
        before.values.firstObjectStateObjectPath !== 'void' &&
        before.values.firstObjectStateStateGroup !== 'void' &&
        Number(before.values.firstObjectStateSourceCount) > 0 &&
        Number(before.values.firstObjectStateDrawCount) > 0 &&
        before.values.firstHitObjectState !== 'void' &&
        before.values.firstHitObjectStateObjectPath !== 'void' &&
        before.values.firstHitObjectStateStateGroup !== 'void' &&
        Number(before.values.firstHitObjectStateSourceCount) > 0 &&
        Number(before.values.firstHitObjectStateShapeCount) > 0 &&
        Number(before.values.firstDrawItemAlpha) > 0 &&
        Number(before.values.firstHitShapePriority) > 0 &&
        Number(before.values.estimatedVertexCount) > 0 &&
        before.values.firstDrawItemGridContinuityOk === '1' &&
        before.values.firstDrawItemAllCellsSameItem === '1' &&
        before.values.crossItemIndexContiguityOk === '1' &&
        before.values.crossItemMeshCountMatches === '1' &&
        before.values.crossItemNoGap === '1' &&
        Number(before.values.crossItemTotalDrawItems) === Number(before.values.frontDrawItemCount) &&
        Number(before.values.crossItemTotalCells) === Number(before.values.frontMeshCellCount) &&
        before.values.consumerDrawOrderValid === '1' &&
        before.values.consumerAllDrawItemsReachable === '1' &&
        before.values.consumerCellCoverageOk === '1' &&
        Number(before.values.consumerTotalVertexCount) > 0 &&
        Number(before.values.consumerTotalIndexCount) > 0 &&
        before.values.planExists === '1' &&
        before.values.planEntryCountMatches === '1' &&
        before.values.planVertexOffsetsContiguous === '1' &&
        before.values.planIndexOffsetsContiguous === '1' &&
        before.values.planMatchesDrawOrder === '1' &&
        before.values.planVertexTotalMatches === '1' &&
        before.values.planIndexTotalMatches === '1' &&
        before.values.planDrawPassCountMatches === '1' &&
        before.values.consumedFirstCellIndicesValid === '1' &&
        before.values.consumedVertexRangeExpressible === '1' &&
        before.values.consumedIndexRangeExpressible === '1' &&
        before.values.consumedIndexCountMathOk === '1' &&
        before.values.consumedVertexCountMathOk === '1' &&
        before.values.firstDrawItemBufferPositionOk === '1' &&
        before.values.firstDrawItemBufferUvOk === '1' &&
        before.values.firstDrawItemBufferAlphaOk === '1' &&
        before.values.firstDrawItemBufferIndexOk === '1' &&
        before.values.firstDrawItemBufferSharedVertexOk === '1' &&
        before.values.firstDrawItemBufferVertexCountMatch === '1' &&
        before.values.firstDrawItemBufferIndexCountMatch === '1' &&
        before.values.firstDrawItemBufferInteriorPositionOk === '1' &&
        before.values.firstDrawItemBufferInteriorUvOk === '1' &&
        before.values.firstDrawItemBufferInteriorAlphaOk === '1' &&
        before.values.firstDrawItemBufferAllCellsPositionOk === '1' &&
        before.values.firstDrawItemBufferAllCellsUvOk === '1' &&
        Number(before.values.multiDrawItemCount) >= 2 &&
        before.values.multiDrawItemVertexCountMatch === '1' &&
        before.values.multiDrawItemIndexCountMatch === '1' &&
        before.values.multiDrawItemPositionOk === '1' &&
        before.values.multiDrawItemUvOk === '1' &&
        before.values.multiDrawItemAlphaOk === '1' &&
        before.values.multiDrawItemIndexOk === '1' &&
        before.values.multiDrawItemSharedVertexOk === '1' &&
        before.values.multiDrawItemInteriorOk === '1' &&
        before.values.multiDrawItemFirstCellIndicesOk === '1' &&
        before.values.multiDrawItemOffsetContiguousOk === '1' &&
        before.values.multiDrawItemSliceMatchOk === '1' &&
        Number(before.values.multiDrawItemTotalVertexCount) === Number(before.values.rendererPlanVertexCount) &&
        Number(before.values.multiDrawItemTotalIndexCount) === Number(before.values.rendererPlanIndexCount) &&
        resolve.values.stage === 'front-hit-resolve' &&
        Number(resolve.values.frontHitObjectStateCount) > 0 &&
        resolve.values.startHit === '1' &&
        resolve.values.startObject === 'bt_start' &&
        ['press', 'hover', 'active'].includes(resolve.values.startStateClass) &&
        ['control', 'hit-area'].includes(resolve.values.startRole) &&
        resolve.values.startProxy === '0' &&
        Number(resolve.values.startOverlap) > 0 &&
        Number(resolve.values.startCandidateSampleCount) > 0 &&
        Number(resolve.values.frontHitShapeCount) === Number(before.values.frontHitShapeCount) &&
        Number(resolve.values.startPointHitObjectStatesCount) === Number(resolve.values.startPointHitObjectStateCount) &&
        Number(resolve.values.startPointDrawObjectStatesCount) === Number(resolve.values.startPointDrawObjectStateCount) &&
        Number(resolve.values.startPointHitObjectStatesCount) > 0 &&
        Number(resolve.values.startPointDrawObjectStatesCount) > 0 &&
        resolve.values.startPointHitState !== 'void' &&
        resolve.values.startPointHitStateObject === 'bt_start' &&
        resolve.values.startPointHitStateObjectPath.indexOf('bt_start') !== -1 &&
        resolve.values.startPointHitStateGroup !== 'void' &&
        resolve.values.startPointHitStatePath.indexOf('bt_start') !== -1 &&
        ['control', 'hit-area'].includes(resolve.values.startPointHitStateRole) &&
        resolve.values.startPointHitStateSource === 'point-object-state-hit' &&
        Number(resolve.values.startPointHitStateSourceCount) > 0 &&
        Number(resolve.values.startPointHitStateShapeCount) > 0 &&
        Number(resolve.values.startPointHitStateContextScore) > 0 &&
        resolve.values.startPointDrawState !== 'void' &&
        resolve.values.startPointDrawStateObject === 'bt_start' &&
        resolve.values.startPointDrawStateObjectPath.indexOf('bt_start') !== -1 &&
        resolve.values.startPointDrawStateGroup !== 'void' &&
        resolve.values.startPointDrawStatePath.indexOf('bt_start') !== -1 &&
        ['control', 'visual', 'hit-area'].includes(resolve.values.startPointDrawStateRole) &&
        resolve.values.startPointDrawStateSource === 'point-object-state-draw' &&
        Number(resolve.values.startPointDrawStateSourceCount) > 0 &&
        Number(resolve.values.startPointDrawStateDrawCount) > 0 &&
        Number(resolve.values.startPointDrawStateContextScore) > 0 &&
        resolve.values.startFirstCandidateObject === 'bt_start' &&
        resolve.values.startFirstCandidateProxy === '0' &&
        resolve.values.startHitAreaCandidate !== 'void' &&
        resolve.values.startHitAreaObject === 'bt_start' &&
        resolve.values.startHitAreaRole === 'hit-area' &&
        resolve.values.startHitAreaProxy === '0' &&
        resolve.values.missHit === '0' &&
        resolve.values.missOverlap === '0' &&
        resolve.values.missInBounds === '1' &&
        (resolve.values.startSemanticResolveMode === 'hit-object-state' || resolve.values.startSemanticResolveMode === '') &&
        resolve.values.startSemanticObjectPath !== 'void' &&
        resolve.values.startSemanticObjectPath.indexOf('bt_start') !== -1 &&
        resolve.values.startSemanticRole === 'control' &&
        (resolve.values.startSemanticSelection === 'primary' || resolve.values.startSemanticSelection === 'void') &&
        afterFirst.values.hadTarget === '1' &&
        afterFirst.values.cacheHit === '0' &&
        afterFirst.values.invocations === '1' &&
        afterFirst.values.actualDraws === '1' &&
        typeof afterFirst.values.lastPath === 'string' &&
        afterFirst.values.lastPath.indexOf('title.psb') !== -1 &&
        afterFirst.values.fallback === '0' &&
        afterFirst.values.loadedLayerImage === '0' &&
        afterFirst.values.result === 'runtime-visible-bridge' &&
        afterFirst.values.drawTimeConsumptionValid === '1' &&
        Number(afterFirst.values.drawTimeConsumedDrawItemCount) > 0 &&
        afterFirst.values.drawRuntimeResourceBuilt === '1' &&
        afterFirst.values.drawRuntimeSource === 'selected-motion-runtime-layout' &&
        Number(afterFirst.values.drawRuntimeLayoutCount) > 0 &&
        Number(afterFirst.values.drawRuntimeFrontDrawItemCount) > 0 &&
        Number(afterFirst.values.drawRuntimeRenderMethodItemCount) > 0 &&
        Number(afterFirst.values.drawTimeConsumedDrawItemCount) === Number(afterFirst.values.rendererCommandCount) &&
        Number(afterFirst.values.drawTimeConsumedDrawItemCount) <= Number(afterFirst.values.drawRuntimeFrontDrawItemCount) &&
        afterFirst.values.drawTimeDrawPassMatchesPlan === '0' &&
        afterFirst.values.drawTimeVertexCountMatchesPlan === '0' &&
        afterFirst.values.drawTimeIndexCountMatchesPlan === '0' &&
        Number(afterFirst.values.drawTimeConsumedVertexCount) > 0 &&
        Number(afterFirst.values.drawTimeConsumedIndexCount) > 0 &&
        Number(afterFirst.values.drawTimeConsumedCellCount) > 0 &&
        Number(afterFirst.values.drawTimePlanDrawPassCount) === Number(before.values.rendererPlanDrawPassCount) &&
        Number(afterFirst.values.drawTimePlanVertexCount) === Number(before.values.rendererPlanVertexCount) &&
        Number(afterFirst.values.drawTimePlanIndexCount) === Number(before.values.rendererPlanIndexCount) &&
        Number(afterFirst.values.drawTimePlanCellCount) === Number(before.values.frontMeshCellCount) &&
        Number(afterFirst.values.drawTimeRuntimeDrawPassCount) === Number(afterFirst.values.drawTimeConsumedDrawItemCount) &&
        Number(afterFirst.values.drawTimeRuntimeVertexCount) === Number(afterFirst.values.drawTimeConsumedVertexCount) &&
        Number(afterFirst.values.drawTimeRuntimeIndexCount) === Number(afterFirst.values.drawTimeConsumedIndexCount) &&
        Number(afterFirst.values.drawTimeRuntimeCellCount) === Number(afterFirst.values.drawTimeConsumedCellCount) &&
        afterFirst.values.drawTimeCellCountMatchesPlan === '0' &&
        afterFirst.values.drawTimeOffsetContiguousOk === '1' &&
        afterFirst.values.drawTimePerItemCountOk === '1' &&
        afterFirst.values.drawTimePerItemOrderOk === '1' &&
        afterFirst.values.drawTimePerItemSliceOk === '1' &&
        afterFirst.values.drawTimeRuntimeContractOk === '1' &&
        afterFirst.values.drawTimeContractMatchesPlan === '0' &&
        afterFirst.values.drawTimeFirstRuntimeItemOk === '1' &&
        afterFirst.values.drawTimeLastRuntimeItemOk === '1' &&
        afterFirst.values.drawTimeFirstItemPlanOk === '0' &&
        afterFirst.values.drawTimeLastItemPlanOk === '0' &&
        Number(afterFirst.values.drawTimePlanSourceCount) === Number(before.values.rendererPlanDrawPassCount) &&
        Number(afterFirst.values.drawTimeRuntimeSourceCount) === Number(afterFirst.values.drawTimeConsumedDrawItemCount) &&
        afterFirst.values.drawTimePlanHash === afterFirst.values.drawTimeRendererPlanHash &&
        afterFirst.values.drawTimeRuntimeHash !== afterFirst.values.drawTimePlanHash &&
        typeof afterFirst.values.drawTimePlanHash === 'string' &&
        afterFirst.values.drawTimePlanHash.length > 0 &&
        typeof afterFirst.values.drawTimeRuntimeHash === 'string' &&
        afterFirst.values.drawTimeRuntimeHash.length > 0 &&
        typeof afterFirst.values.drawTimeFirstItemHash === 'string' &&
        afterFirst.values.drawTimeFirstItemHash.length > 0 &&
        typeof afterFirst.values.drawTimeLastItemHash === 'string' &&
        afterFirst.values.drawTimeLastItemHash.length > 0 &&
        Number(afterFirst.values.drawTimeFirstItemVertexOffset) >= 0 &&
        Number(afterFirst.values.drawTimeLastItemVertexOffset) >= 0 &&
        Number(afterFirst.values.drawTimeFirstItemVertexCount) > 0 &&
        Number(afterFirst.values.drawTimeLastItemVertexCount) > 0 &&
        Number(afterFirst.values.drawTimeFirstItemCellCount) > 0 &&
        Number(afterFirst.values.drawTimeLastItemCellCount) > 0 &&
        afterFirst.values.commandBufferBuilt === '1' &&
        Number(afterFirst.values.commandBufferCount) > 0 &&
        Number(afterFirst.values.commandBufferCount) === Number(afterFirst.values.drawTimeConsumedDrawItemCount) &&
        Number(afterFirst.values.commandBufferCount) <= Number(afterFirst.values.drawRuntimeFrontDrawItemCount) &&
        afterFirst.values.commandBufferMatchesRendererPlan === '0' &&
        afterFirst.values.commandBufferRuntimeContractOk === '1' &&
        afterFirst.values.commandBufferOffsetsContiguous === '1' &&
        afterFirst.values.commandBufferPerEntryOk === '1' &&
        afterFirst.values.commandBufferHash === afterFirst.values.drawTimeRuntimeHash &&
        Number(afterFirst.values.commandBufferFirstDrawItemIndex) === 0 &&
        Number(afterFirst.values.commandBufferFirstVertexOffset) === 0 &&
        Number(afterFirst.values.commandBufferFirstIndexOffset) === 0 &&
        Number(afterFirst.values.commandBufferFirstFirstCellIndex) === 0 &&
        Number(afterFirst.values.commandBufferFirstVertexCount) > 0 &&
        Number(afterFirst.values.commandBufferFirstIndexCount) > 0 &&
        Number(afterFirst.values.commandBufferFirstCellCount) > 0 &&
        Number(afterFirst.values.commandBufferLastVertexOffset) >= 0 &&
        Number(afterFirst.values.commandBufferLastVertexCount) > 0 &&
        Number(afterFirst.values.commandBufferLastCellCount) > 0 &&
        afterFirst.values.rendererCommandBuilt === '1' &&
        Number(afterFirst.values.rendererCommandCount) > 0 &&
        Number(afterFirst.values.rendererCommandCount) === Number(afterFirst.values.drawTimeConsumedDrawItemCount) &&
        Number(afterFirst.values.rendererCommandCount) <= Number(afterFirst.values.drawRuntimeFrontDrawItemCount) &&
        Number(afterFirst.values.rendererCommandVertexTotal) === Number(afterFirst.values.drawTimeConsumedVertexCount) &&
        Number(afterFirst.values.rendererCommandIndexTotal) === Number(afterFirst.values.drawTimeConsumedIndexCount) &&
        Number(afterFirst.values.rendererCommandCellTotal) === Number(afterFirst.values.drawTimeConsumedCellCount) &&
        afterFirst.values.rendererCommandRuntimeContractOk === '1' &&
        afterFirst.values.rendererCommandMatchesRendererPlan === '0' &&
        afterFirst.values.rendererCommandSharedHash === afterFirst.values.drawTimeRuntimeHash &&
        afterFirst.values.rendererCommandHash !== afterFirst.values.drawTimeRuntimeHash &&
        afterFirst.values.rendererCommandMismatchIndex !== '-1' &&
        afterFirst.values.rendererCommandMismatchKind !== 'none' &&
        afterFirst.values.rendererCommandFirstMismatchField !== 'none' &&
        afterFirst.values.rendererCommandMismatchDetails !== '' &&
        afterFirst.values.rendererCommandMismatchDetails !== 'void' &&
        afterFirst.values.rendererCommandPlanCompared === '1' &&
        Number(afterFirst.values.rendererCommandPlanCount) === Number(before.values.rendererPlanDrawPassCount) &&
        Number(afterFirst.values.rendererCommandEntryComparedCount) === Number(afterFirst.values.rendererCommandCount) &&
        Number(afterFirst.values.rendererCommandEntryMatchCount) < Number(afterFirst.values.rendererCommandCount) &&
        afterFirst.values.rendererCommandPlanHash === afterFirst.values.drawTimePlanHash &&
        afterFirst.values.rendererCommandPlanHash !== afterFirst.values.rendererCommandSharedHash &&
        typeof afterFirst.values.rendererCommandSharedHash === 'string' &&
        afterFirst.values.rendererCommandSharedHash.length > 0 &&
        !!consumer &&
        consumer.values.ran === '1' &&
        consumer.values.built === '1' &&
        consumer.values.source === 'rendererCommandEntries' &&
        Number(consumer.values.commandCount) === Number(afterFirst.values.rendererCommandCount) &&
        Number(consumer.values.vertexTotal) === Number(afterFirst.values.rendererCommandVertexTotal) &&
        Number(consumer.values.indexTotal) === Number(afterFirst.values.rendererCommandIndexTotal) &&
        Number(consumer.values.cellTotal) === Number(afterFirst.values.rendererCommandCellTotal) &&
        Number(consumer.values.vertexTotal) === Number(afterFirst.values.drawTimeConsumedVertexCount) &&
        Number(consumer.values.indexTotal) === Number(afterFirst.values.drawTimeConsumedIndexCount) &&
        Number(consumer.values.cellTotal) === Number(afterFirst.values.drawTimeConsumedCellCount) &&
        consumer.values.offsetsContiguous === '1' &&
        consumer.values.perEntryOk === '1' &&
        consumer.values.orderOk === '1' &&
        consumer.values.sliceOk === '1' &&
        typeof consumer.values.firstCommandHash === 'string' &&
        consumer.values.firstCommandHash.length > 0 &&
        typeof consumer.values.lastCommandHash === 'string' &&
        consumer.values.lastCommandHash.length > 0 &&
        consumer.values.firstCommandHash === afterFirst.values.drawTimeFirstItemHash &&
        consumer.values.lastCommandHash === afterFirst.values.drawTimeLastItemHash &&
        consumer.values.matchesProducer === '1' &&
        consumer.values.mismatchKind === 'none' &&
        consumer.values.mismatchIndex === '-1' &&
        (consumer.values.mismatchDetails === '' || consumer.values.mismatchDetails === 'void') &&
        consumer.values.hashMatchesCommand === '1' &&
        consumer.values.commandHash === afterFirst.values.rendererCommandHash &&
        (function() {
          const upStep = byStep['player.rendererFrontState.rendererUploadPrep'];
          if (!upStep) return false;
          const up = upStep.values;
          return up.prepared === '1' &&
            up.ran === '1' &&
            up.source === 'rendererCommandEntries' &&
            Number(up.commandCount) === Number(afterFirst.values.rendererCommandCount) &&
            Number(up.vertexBufferCount) === Number(afterFirst.values.rendererCommandVertexTotal) &&
            Number(up.indexBufferCount) === Number(afterFirst.values.rendererCommandIndexTotal) &&
            Number(up.cellCount) === Number(afterFirst.values.rendererCommandCellTotal) &&
            Number(up.vertexWriteCount) === Number(up.vertexBufferCount) &&
            Number(up.indexWriteCount) === Number(up.indexBufferCount) &&
            Number(up.alphaWriteCount) === Number(up.vertexWriteCount) &&
            Number(up.uvWriteCount) === Number(up.vertexWriteCount) &&
            up.offsetsOk === '1' &&
            up.rangesOk === '1' &&
            up.perCommandOk === '1' &&
            up.mismatchKind === 'none' &&
            up.mismatchIndex === '-1' &&
            up.vertexHash !== up.indexHash &&
            up.vertexHash !== up.alphaHash &&
            up.vertexHash !== up.uvHash &&
            up.indexHash !== up.alphaHash &&
            typeof up.firstVertexSample === 'string' && up.firstVertexSample.length > 0 &&
            typeof up.lastVertexSample === 'string' && up.lastVertexSample.length > 0 &&
            typeof up.firstIndexSample === 'string' && up.firstIndexSample.length > 0 &&
            typeof up.lastIndexSample === 'string' && up.lastIndexSample.length > 0 &&
            up.firstVertexSample !== up.lastVertexSample &&
            up.firstIndexSample !== up.lastIndexSample &&
            up.vertexHash !== 'void' &&
            up.indexHash !== 'void' &&
            up.alphaHash !== 'void' &&
            up.uvHash !== 'void' &&
            // staging artifact verification: real CPU-side arrays were populated
            up.stagingArtifactPopulated === '1' &&
            up.stagingVertexArrayHash === up.vertexHash &&
            up.stagingIndexArrayHash === up.indexHash &&
            up.stagingAlphaArrayHash === up.alphaHash &&
            up.stagingUvArrayHash === up.uvHash &&
            typeof up.stagingFirstPosSample === 'string' && up.stagingFirstPosSample.length > 0 &&
            typeof up.stagingLastPosSample === 'string' && up.stagingLastPosSample.length > 0 &&
            typeof up.stagingFirstUvSample === 'string' && up.stagingFirstUvSample.length > 0 &&
            typeof up.stagingLastUvSample === 'string' && up.stagingLastUvSample.length > 0 &&
            typeof up.stagingFirstAlphaSample === 'string' && up.stagingFirstAlphaSample.length > 0 &&
            typeof up.stagingLastAlphaSample === 'string' && up.stagingLastAlphaSample.length > 0 &&
            up.stagingFirstPosSample !== up.stagingLastPosSample &&
            up.stagingFirstUvSample !== up.stagingLastUvSample &&
            Number(up.stagingIndexRangeMax) > Number(up.stagingIndexRangeMin) &&
            up.stagingVertexArrayHash !== 'void' &&
            up.stagingIndexArrayHash !== 'void' &&
            up.stagingAlphaArrayHash !== 'void' &&
            up.stagingUvArrayHash !== 'void' &&
            Number(up.m4SurfaceChainCommandCount) > 0 &&
            Number(up.m4MaxSurfaceChainLength) >= 1 &&
            Number(up.m4ViewportTransformedVertexCount) > 0 &&
            Number(up.m4SamplePixelX) >= 0 &&
            Number(up.m4SamplePixelY) >= 0;
        })() &&
        (function() {
          const sdStep = byStep['player.rendererFrontState.rendererShadowDraw'];
          if (!sdStep) return false;
          const sd = sdStep.values;
          return sd.ran === '1' &&
            sd.consumed === '1' &&
            typeof sd.source === 'string' &&
            sd.source.indexOf('stagingArtifact') !== -1 &&
            sd.source.indexOf('rendererCommandEntries') !== -1 &&
            Number(sd.consumedCommandCount) === Number(afterFirst.values.rendererCommandCount) &&
            Number(sd.consumedVertexCount) === Number(afterFirst.values.rendererCommandVertexTotal) &&
            Number(sd.consumedIndexCount) === Number(afterFirst.values.rendererCommandIndexTotal) &&
            Number(sd.consumedCellCount) === Number(afterFirst.values.rendererCommandCellTotal) &&
            sd.indexInRange === '1' &&
            Number(sd.indexRangeMax) > Number(sd.indexRangeMin) &&
            Number(sd.indexRangeMin) >= 0 &&
            Number(sd.indexRangeMax) < Number(sd.consumedVertexCount) &&
            Number(sd.coverageMinX) < Number(sd.coverageMaxX) &&
            Number(sd.coverageMinY) < Number(sd.coverageMaxY) &&
            Number(sd.coveredCellCount) === Number(sd.consumedCellCount) &&
            Number(sd.coveredTriangleCount) === Number(sd.consumedCellCount) * 2 &&
            Number(sd.coveredTriangleCount) === Number(sd.consumedIndexCount) / 3 &&
            Number(sd.nonZeroAlphaVertices) > 0 &&
            sd.consumedPosHash !== 'void' &&
            sd.consumedUvHash !== 'void' &&
            sd.consumedAlphaHash !== 'void' &&
            sd.consumedIndexHash !== 'void' &&
            sd.consumedCompositeHash !== 'void' &&
            sd.consumedPosHash !== sd.consumedUvHash &&
            sd.consumedPosHash !== sd.consumedAlphaHash &&
            sd.consumedPosHash !== sd.consumedIndexHash &&
            sd.consumedUvHash !== sd.consumedAlphaHash &&
            sd.consumedIndexHash !== sd.consumedAlphaHash &&
            sd.hashMatchesStaging === '1' &&
            sd.firstConsumedTriangle !== 'void' &&
            sd.firstConsumedTriangle.length > 0 &&
            sd.firstConsumedPixelSample !== 'void' &&
            sd.firstConsumedPixelSample.length > 0 &&
            sd.lastConsumedTriangle !== 'void' &&
            sd.lastConsumedTriangle.length > 0 &&
            sd.mismatchKind === 'none' &&
            sd.mismatchIndex === '-1';
        })() &&
        (function() {
          const odStep = byStep['player.rendererFrontState.rendererOffscreenDraw'];
          if (!odStep) return false;
          const od = odStep.values;
          const sdStep2 = byStep['player.rendererFrontState.rendererShadowDraw'];
          const sdVals = sdStep2 ? sdStep2.values : {};
          return od.ran === '1' &&
            od.consumed === '1' &&
            typeof od.source === 'string' &&
            od.source.indexOf('stagingArtifact') !== -1 &&
            od.source.indexOf('rendererCommandEntries') !== -1 &&
            Number(od.width) > 0 &&
            Number(od.height) > 0 &&
            Number(od.tileGridW) > 0 &&
            Number(od.tileGridH) > 0 &&
            Number(od.commandCount) === Number(afterFirst.values.rendererCommandCount) &&
            Number(od.cellCount) === Number(afterFirst.values.rendererCommandCellTotal) &&
            Number(od.cellCount) === Number(sdVals.consumedCellCount) &&
            Number(od.cellCount) === Number(sdVals.coveredCellCount) &&
            Number(od.triangleCount) === Number(od.cellCount) * 2 &&
            Number(od.triangleCount) === Number(sdVals.coveredTriangleCount) &&
            Number(od.triangleCount) === Number(sdVals.consumedIndexCount) / 3 &&
            Number(od.coveredTileCount) > 0 &&
            Number(od.coveredTileCount) <= Number(od.tileGridW) * Number(od.tileGridH) &&
            Number(od.alphaNonZeroTileCount) > 0 &&
            Number(od.alphaNonZeroTileCount) <= Number(od.coveredTileCount) &&
            Number(od.alphaAccum) > 0 &&
            Number(od.boundsMinX) < Number(od.boundsMaxX) &&
            Number(od.boundsMinY) < Number(od.boundsMaxY) &&
            typeof od.coverageHash === 'string' && od.coverageHash.length > 0 &&
            typeof od.alphaHash === 'string' && od.alphaHash.length > 0 &&
            typeof od.compositeHash === 'string' && od.compositeHash.length > 0 &&
            od.coverageHash !== od.alphaHash &&
            od.coverageHash !== od.compositeHash &&
            od.alphaHash !== od.compositeHash &&
            od.coverageHash !== (sdVals.consumedPosHash || '') &&
            od.coverageHash !== (sdVals.consumedCompositeHash || '') &&
            od.alphaHash !== (sdVals.consumedAlphaHash || '') &&
            od.compositeHash !== (sdVals.consumedCompositeHash || '') &&
            typeof od.firstTileSample === 'string' && od.firstTileSample.length > 0 &&
            od.firstTileSample !== 'void' &&
            typeof od.lastTileSample === 'string' && od.lastTileSample.length > 0 &&
            od.lastTileSample !== 'void' &&
            typeof od.firstAlphaTileSample === 'string' && od.firstAlphaTileSample.length > 0 &&
            od.firstAlphaTileSample !== 'void' &&
            od.mismatchKind === 'none' &&
            od.mismatchIndex === '-1';
        })() &&
        (function() {
          const brStep = byStep['player.rendererFrontState.rendererDiagnosticBridge'];
          if (!brStep) return false;
          const br = brStep.values;
          const odStep2 = byStep['player.rendererFrontState.rendererOffscreenDraw'];
          const odVals = odStep2 ? odStep2.values : {};
          const sdStep2 = byStep['player.rendererFrontState.rendererShadowDraw'];
          const sdVals2 = sdStep2 ? sdStep2.values : {};
          return br.built === '1' &&
            br.wouldDraw === '1' &&
            typeof br.source === 'string' &&
            br.source.indexOf('rendererCommandEntries') !== -1 &&
            br.source.indexOf('stagingArtifact') !== -1 &&
            br.source.indexOf('offscreenDraw') !== -1 &&
            Number(br.targetWidth) === Number(odVals.width) &&
            Number(br.targetWidth) === 1280 &&
            Number(br.targetHeight) === Number(odVals.height) &&
            Number(br.targetHeight) === 720 &&
            br.compatibleWithLayerTarget === '1' &&
            typeof br.compatibleDetail === 'string' && br.compatibleDetail.length > 0 &&
            Number(br.commandCount) === Number(afterFirst.values.rendererCommandCount) &&
            Number(br.cellCount) === Number(afterFirst.values.rendererCommandCellTotal) &&
            Number(br.cellCount) === Number(odVals.cellCount) &&
            Number(br.triangleCount) === Number(odVals.triangleCount) &&
            Number(br.triangleCount) === Number(br.cellCount) * 2 &&
            Number(br.coveredTileCount) > 0 &&
            Number(br.coveredTileCount) <= Number(odVals.tileGridW) * Number(odVals.tileGridH) &&
            Number(br.alphaNonZeroTileCount) > 0 &&
            Number(br.alphaNonZeroTileCount) <= Number(br.coveredTileCount) &&
            Number(br.alphaAccum) > 0 &&
            Number(br.boundsMinX) < Number(br.boundsMaxX) &&
            Number(br.boundsMinY) < Number(br.boundsMaxY) &&
            typeof br.coverageHash === 'string' && br.coverageHash.length > 0 &&
            br.coverageHash !== 'void' &&
            typeof br.alphaHash === 'string' && br.alphaHash.length > 0 &&
            br.alphaHash !== 'void' &&
            typeof br.compositeHash === 'string' && br.compositeHash.length > 0 &&
            br.compositeHash !== 'void' &&
            br.coverageHash !== br.alphaHash &&
            br.coverageHash !== br.compositeHash &&
            br.alphaHash !== br.compositeHash &&
            br.coverageHash === odVals.coverageHash &&
            br.alphaHash === odVals.alphaHash &&
            br.compositeHash === odVals.compositeHash &&
            typeof br.blendSummary === 'string' && br.blendSummary.length > 0 &&
            typeof br.alphaSummary === 'string' && br.alphaSummary.length > 0 &&
            typeof br.drawTargetCompat === 'string' && br.drawTargetCompat.length > 0 &&
            br.drawTargetCompat.indexOf('bridge-would-draw') !== -1 &&
            typeof br.firstTileSample === 'string' && br.firstTileSample.length > 0 &&
            br.firstTileSample !== 'void' &&
            typeof br.lastTileSample === 'string' && br.lastTileSample.length > 0 &&
            br.lastTileSample !== 'void' &&
            typeof br.firstAlphaTileSample === 'string' && br.firstAlphaTileSample.length > 0 &&
            br.firstAlphaTileSample !== 'void' &&
            br.mismatchKind === 'none' &&
            br.mismatchIndex === '-1';
        })() &&
        (function() {
          const tsStep = byStep['player.rendererFrontState.timeSemantics'];
          if (!tsStep) return false;
          const ts = tsStep.values;
          if (ts.probed !== '1') return false;
          if (ts.nestedMotionCount === 'void') return false;
          if (ts.tickProbeCount === 'void' || Number(ts.tickProbeCount) <= 0) return false;
          const nestedCount = Number(ts.nestedMotionCount);
          if (nestedCount > 0) {
            if (ts.timeOffsetConsumed !== '1') return false;
            if (ts.childEvalTickMatch !== '1') return false;
            if (ts.firstNestedMotionPath === 'void' || ts.firstNestedMotionPath === 'none') return false;
            if (isNaN(Number(ts.childEvalTickSample))) return false;
            if (isNaN(Number(ts.parentTickSample))) return false;
            if (isNaN(Number(ts.timeOffsetSample))) return false;
            if (isNaN(Number(ts.requestedTickSample))) return false;
            if (isNaN(Number(ts.effectiveTickSample))) return false;
          } else {
            if (ts.skipReason === 'void' || ts.skipReason === '') return false;
            if (ts.skipReason !== 'no-nested-motion' &&
                ts.skipReason !== 'nested-motion-not-in-selected-layout') return false;
            if (Number(ts.metadataNestedMotionRefCount || 0) > 0 &&
                ts.skipReason !== 'nested-motion-not-in-selected-layout') return false;
          }
          return true;
        })() &&
        (function() {
          const lsStep = byStep['player.rendererFrontState.limitSemantics'];
          if (!lsStep) return false;
          const ls = lsStep.values;
          if (ls.probed !== '1') return false;
          if (ls.metadataSurveyFrameCount === 'void') return false;
          const surveyCount = Number(ls.metadataSurveyFrameCount);
          if (surveyCount <= 0) {
            if (ls.skipReason === 'void' || ls.skipReason === '') return false;
            if (ls.skipReason !== 'no-frames-with-coords') return false;
            return true;
          }
          if (ls.childLimPropCount === 'void') return false;
          if (Number(ls.childLimPropCount) <= 0) return false;
          if (ls.singleFrameNormalizeCount === 'void') return false;
          if (Number(ls.singleFrameNormalizeCount) <= 0) return false;
          if (ls.interpolationFramePairCount === 'void') return false;
          if (Number(ls.interpolationFramePairCount) <= 0) return false;
          if (ls.coordInterpolationCount === 'void') return false;
          if (Number(ls.coordInterpolationCount) <= 0) return false;
          if (ls.interpolationNormalizeCount === 'void') return false;
          if (ls.sampleParentLimOriginX === 'void' || ls.sampleParentLimOriginY === 'void') return false;
          if (ls.sampleParentLimWidth === 'void' || ls.sampleParentLimHeight === 'void') return false;
          if (Number(ls.sampleParentLimWidth) <= 0 || Number(ls.sampleParentLimHeight) <= 0) return false;
          const nanCount = Number(ls.nanCoordCount);
          const infCount = Number(ls.infCoordCount);
          if (nanCount > 0 || infCount > 0) {
            if (Number(ls.nanInfPathVerified) !== 1) return false;
            if (ls.sampleCoordBeforeX === 'void' || ls.sampleCoordAfterX === 'void') return false;
            if (Number(ls.sampleCoordBeforeX) === Number(ls.sampleCoordAfterX)) return false;
          } else {
            if (ls.skipReason !== 'no-nan-inf-in-evaluated-frames') return false;
          }
          return true;
        })() &&
        afterCache.values.hadTarget === '1' &&
        afterCache.values.invocations === '2' &&
	        afterCache.values.actualDraws === '1' &&
	        afterCache.values.cacheHit === '1' &&
	        afterCache.values.result === 'cache-hit' &&
	        !!cmdSample &&
	        cmdSample.values.compared === '1' &&
	        Number(cmdSample.values.cmdCount) === Number(afterFirst.values.rendererCommandCount) &&
	        Number(cmdSample.values.planCount) === Number(before.values.rendererPlanDrawPassCount) &&
	        Number(cmdSample.values.comparedCount) === Number(cmdSample.values.cmdCount) &&
	        cmdSample.values.planHash === afterFirst.values.rendererCommandPlanHash &&
	        cmdSample.values.sharedHash === afterFirst.values.rendererCommandSharedHash &&
	        cmdSample.values.planHash !== cmdSample.values.sharedHash &&
	        afterFirst.values.drawTimeRuntimeContractOk === '1' &&
	        afterFirst.values.commandBufferRuntimeContractOk === '1' &&
	        afterFirst.values.rendererCommandRuntimeContractOk === '1' &&
	        afterFirst.values.drawTimeOffsetContiguousOk === '1' &&
	        afterFirst.values.drawTimePerItemCountOk === '1' &&
	        afterFirst.values.drawTimePerItemOrderOk === '1' &&
	        afterFirst.values.drawTimePerItemSliceOk === '1' &&
	        Number(afterFirst.values.drawTimeRuntimeDrawPassCount) === Number(afterFirst.values.rendererCommandCount) &&
	        Number(afterFirst.values.drawTimeRuntimeDrawPassCount) < Number(before.values.rendererPlanDrawPassCount) &&
	        Number(cmdSample.values.entriesMatchCount) < Number(cmdSample.values.cmdCount) &&
	        cmdSample.values.firstMismatch !== '-1' &&
	        cmdSample.values.firstMismatchField !== 'none' &&
	        cmdSample.values.firstMismatchDetail !== '' &&
	        cmdSample.values.firstMismatchDetail !== 'void' &&
        (function() {
          const rmStep = byStep['player.rendererFrontState.renderMethodSemantics'];
          if (!rmStep) return false;
          const rm = rmStep.values;
          if (rm.probed !== '1') return false;
          if (rm.renderMethodStackBuilt !== '1') return false;
          if (rm.layoutMergeCount === 'void' || Number(rm.layoutMergeCount) < 0) return false;
          if (rm.drawItemType2Count === 'void' || Number(rm.drawItemType2Count) < 0) return false;
          if (rm.drawItemType1Count === 'void') return false;
          if (rm.totalItems === 'void' || Number(rm.totalItems) <= 0) return false;
          if (rm.surfaceCount === 'void' || Number(rm.surfaceCount) <= 0) return false;
          if (rm.itemWithSurfaceCount === 'void' || Number(rm.itemWithSurfaceCount) <= 0) return false;
          if (Number(rm.surfaceCount) < Number(rm.itemWithSurfaceCount)) return false;
          if (Number(rm.itemWithSurfaceCount) > Number(rm.totalItems)) return false;
          if (rm.firstSampleSurfaceCount === 'void' || Number(rm.firstSampleSurfaceCount) <= 0) return false;
          if (rm.firstSampleSurfaceOriginW === 'void' || rm.firstSampleSurfaceOriginH === 'void') return false;
          if (rm.firstSampleSurfaceOpa === 'void') return false;
          if (rm.firstSampleSurfaceType === 'void') return false;
          if (rm.firstSampleSurfaceMat00 === 'void' || rm.firstSampleSurfaceMat11 === 'void') return false;
          if (isNaN(Number(rm.firstSampleSurfaceMat00)) || isNaN(Number(rm.firstSampleSurfaceMat11))) return false;
          if (rm.linkedLayoutCount === 'void' || Number(rm.linkedLayoutCount) <= 0) return false;
          if (rm.linkedCommandCount === 'void' || Number(rm.linkedCommandCount) <= 0) return false;
          if (Number(rm.linkedCommandCount) > Number(afterFirst.values.rendererCommandCount)) return false;
          if (Number(rm.linkedLayoutCount) < Number(rm.linkedCommandCount)) return false;
          if (rm.rendererCommandConsumedIR !== '1') return false;
          if (consumer.values.consumedIR !== '1') return false;
          if (rm.m2SelfTested !== '1') return false;
          if (rm.m2SelfTestPassed !== '1') return false;
          if (rm.m2SampleMaxAbsDelta === 'void' || Number(rm.m2SampleMaxAbsDelta) > 0.001) return false;
          if (rm.m2SingleSurfaceItemCount === 'void' || Number(rm.m2SingleSurfaceItemCount) <= 0) return false;
          if (rm.m2UnsupportedDemuxCount === 'void' || isNaN(Number(rm.m2UnsupportedDemuxCount))) return false;
          if (rm.m2SampleMat00 === 'void' || rm.m2SampleMat11 === 'void') return false;
          if (isNaN(Number(rm.m2SampleMat00)) || isNaN(Number(rm.m2SampleMat11))) return false;
          if (rm.m3SelfTested !== '1') return false;
          if (rm.m3SelfTestPassed !== '1') return false;
          if (rm.m3MultiSurfaceItemCount === 'void' || Number(rm.m3MultiSurfaceItemCount) <= 0) return false;
          if (rm.m3DemuxResolvedCount === 'void' || Number(rm.m3DemuxResolvedCount) <= 0) return false;
          if (rm.m3SampleSurfaceCount === 'void' || Number(rm.m3SampleSurfaceCount) !== 2) return false;
          if (rm.m3SampleMaxAbsDelta === 'void' || Number(rm.m3SampleMaxAbsDelta) > 0.001) return false;
          if (rm.m3SampleMat00 === 'void' || rm.m3SampleMat11 === 'void') return false;
          if (isNaN(Number(rm.m3SampleMat00)) || isNaN(Number(rm.m3SampleMat11))) return false;
          if (rm.m4SelfTested !== '1') return false;
          if (rm.m4SelfTestPassed !== '1') return false;
          if (rm.m4SurfaceChainCommandCount === 'void' || Number(rm.m4SurfaceChainCommandCount) <= 0) return false;
          if (rm.m4MaxSurfaceChainLength === 'void' || Number(rm.m4MaxSurfaceChainLength) < 2) return false;
          if (rm.m4RemappedVertexCount === 'void' || Number(rm.m4RemappedVertexCount) <= 0) return false;
          if (rm.m4ViewportTransformedVertexCount === 'void' || Number(rm.m4ViewportTransformedVertexCount) <= 0) return false;
          if (rm.m4SampleMaxAbsDelta === 'void' || Number(rm.m4SampleMaxAbsDelta) > 0.001) return false;
          if (rm.m4SampleNdcX === 'void' || rm.m4SampleNdcY === 'void') return false;
	          if (rm.m4SamplePixelX === 'void' || rm.m4SamplePixelY === 'void') return false;
	          if (isNaN(Number(rm.m4SampleNdcX)) || isNaN(Number(rm.m4SampleNdcY))) return false;
	          if (isNaN(Number(rm.m4SamplePixelX)) || isNaN(Number(rm.m4SamplePixelY))) return false;
	          if (rm.m5SelfTested !== '1') return false;
	          if (rm.m5SelfTestPassed !== '1') return false;
	          if (rm.m5Type1SurfaceCount === 'void' || Number(rm.m5Type1SurfaceCount) <= 0) return false;
	          if (rm.m5ControlPointSurfaceConsumed !== '1') return false;
	          if (rm.m5SampleDeviationDist === 'void' || Number(rm.m5SampleDeviationDist) <= 0.05) return false;
	          if (rm.m5SampleAffinePixelX === 'void' || rm.m5SampleDeformedPixelX === 'void') return false;
	          if (rm.m5SampleAffinePixelY === 'void' || rm.m5SampleDeformedPixelY === 'void') return false;
	          if (isNaN(Number(rm.m5SampleAffinePixelX)) || isNaN(Number(rm.m5SampleDeformedPixelX))) return false;
	          if (isNaN(Number(rm.m5SampleAffinePixelY)) || isNaN(Number(rm.m5SampleDeformedPixelY))) return false;
	          if (Math.abs(Number(rm.m5SampleAffinePixelX) - Number(rm.m5SampleDeformedPixelX)) < 0.05 &&
	              Math.abs(Number(rm.m5SampleAffinePixelY) - Number(rm.m5SampleDeformedPixelY)) < 0.05) return false;
	          if (rm.m5SampleControlPt1X === 'void' || rm.m5SampleControlPt1Y === 'void') return false;
	          if (Number(rm.m5SampleControlPt1X) === 0.333333 &&
	              Number(rm.m5SampleControlPt1Y) === 0) return false;
	          const type1Count = Number(rm.drawItemType1Count);
          const type2Count = Number(rm.drawItemType2Count);
          const type3Count = Number(rm.layoutMergeCount);
          const totalItems = Number(rm.totalItems);
          if (type2Count + type3Count > 0 && type2Count + type3Count !== totalItems - type1Count) return false;
          const consumedType1 = Number(rm.consumedType1CommandCount);
          const consumedType2 = Number(rm.consumedType2CommandCount);
          const consumedType3 = Number(rm.consumedType3CommandCount);
          if (isNaN(consumedType1) || isNaN(consumedType2) || isNaN(consumedType3)) return false;
          if (consumedType1 + consumedType2 + consumedType3 !== Number(rm.linkedCommandCount)) return false;
          if (consumedType1 > type1Count || consumedType2 > type2Count || consumedType3 > type3Count) return false;
          if (rm.firstSampleLabel === 'void' || rm.firstSampleLabel.length === 0) return false;
          if (type1Count === 0) {
            if (rm.skipReason === 'void' || rm.skipReason === '') return false;
            var validReasons = [
              'no-bp-in-scanned-frames',
              'bp-present-in-metadata-but-not-in-type1-ir-items',
              'no-frames-with-content',
              'no-frames-with-content-for-render-method-ir'
            ];
            if (validReasons.indexOf(rm.skipReason) === -1) return false;
          }
          var src = rm.rendererCommandSource;
          if (src === 'void' || String(src).indexOf('renderMethodIR-in-') === -1) return false;
          if (consumer.values.commandSource === 'void' ||
              String(consumer.values.commandSource).indexOf('renderMethodIR-in-') === -1) return false;
          return true;
        })() &&
        (function() {
          const affStep = byStep['player.rendererFrontState.affineFrontMesh'];
          if (!affStep) return false;
          const aff = affStep.values;
          if (aff.probed !== '1') return false;
          if (aff.affinePositionGenerated !== '1') return false;
          if (aff.affineSelfTested !== '1') return false;
          if (aff.affineSelfTestPassed !== '1') return false;
          if (aff.affineSelfTestShearOk !== '1') return false;
          if (aff.affineSelfTestNestedOk !== '1') return false;
          if (aff.affineSelfTestNonAxisAligned !== '1') return false;
          if (aff.affineConsumerSelfTested !== '1') return false;
          if (aff.affineConsumerSelfTestPassed !== '1') return false;
          if (aff.affineConsumerSelfTestNonAxisAligned !== '1') return false;
          if (aff.affineConsumerUploadPrepared !== '1') return false;
          if (aff.affineConsumerStagingPopulated !== '1') return false;
          if (aff.affineConsumerShadowConsumed !== '1') return false;
          if (Number(aff.affineConsumerCommandCount) !== 1) return false;
          if (Number(aff.affineConsumerVertexCount) <= 0) return false;
          if (Number(aff.affineConsumerIndexCount) <= 0) return false;
          if (Number(aff.affineConsumerCellCount) !== 4) return false;
          if (Number(aff.affineConsumerTriangleCount) !== 8) return false;
          if (Number(aff.itemCount) <= 0) return false;
          if (Number(aff.affinePathItemCount) < Number(aff.nonAxisAlignedItemCount)) return false;
          const nonAxis = Number(aff.nonAxisAlignedItemCount);
          if (nonAxis > 0) {
            if (aff.sampleQ0x === 'void' || aff.sampleIconWidth === 'void') return false;
            if (Number(aff.sampleIconWidth) <= 0) return false;
            const q0x = Number(aff.sampleQ0x);
            const q0y = Number(aff.sampleQ0y);
            const q1x = Number(aff.sampleQ1x);
            const q1y = Number(aff.sampleQ1y);
            const q2x = Number(aff.sampleQ2x);
            const q2y = Number(aff.sampleQ2y);
            const q3x = Number(aff.sampleQ3x);
            const q3y = Number(aff.sampleQ3y);
            const nonAxisShape =
              Math.abs(q0y - q1y) > 0.001 ||
              Math.abs(q1x - q2x) > 0.001 ||
              Math.abs(q2y - q3y) > 0.001 ||
              Math.abs(q3x - q0x) > 0.001;
            if (!nonAxisShape) return false;
          } else {
            if (aff.skipReason === 'void' || aff.skipReason === '') return false;
            var validReasons = [
              'no-non-axis-aligned-items-in-front-layouts',
            ];
            if (validReasons.indexOf(aff.skipReason) === -1) return false;
          }
          return true;
        })() &&
        (function() {
          const defStep = byStep['player.rendererFrontState.meshDeformation'];
          if (!defStep) return false;
          const def = defStep.values;
          if (def.probed !== '1') return false;
          if (def.meshDeformSelfTested !== '1') return false;
          if (def.meshDeformSelfTestPassed !== '1') return false;
          if (def.meshDeformInteriorDeviated !== '1') return false;
          if (def.meshDeformConsumerSelfTested !== '1') return false;
          if (def.meshDeformConsumerSelfTestPassed !== '1') return false;
          if (def.meshDeformConsumerUploadPrepared !== '1') return false;
          if (def.meshDeformConsumerStagingPopulated !== '1') return false;
          if (def.meshDeformConsumerShadowConsumed !== '1') return false;
          if (Number(def.meshDeformConsumerCommandCount) !== 1) return false;
          if (Number(def.meshDeformConsumerVertexCount) <= 0) return false;
          if (Number(def.meshDeformConsumerIndexCount) <= 0) return false;
          if (Number(def.meshDeformConsumerCellCount) !== 4) return false;
          if (Number(def.meshDeformConsumerTriangleCount) !== 8) return false;
          if (Number(def.sampleInteriorDeviationDist) <= 0.05) return false;
          if (Math.abs(Number(def.sampleInteriorDeformedX) - Number(def.sampleInteriorAffineX)) < 0.05) return false;
          if (Number(def.type1ItemCount) === 0 && Number(def.bpFrameCount) === 0) {
            if (def.skipReason === 'void' || def.skipReason === '') return false;
            var validReasons = [
              'no-type1-or-bp-in-front-layouts',
            ];
            if (validReasons.indexOf(def.skipReason) === -1) return false;
          }
          return true;
        })();
    },
  },
];

function rowHasError(row) {
  if (!row) return true;
  if (Object.prototype.hasOwnProperty.call(row.values, 'error')) return true;
  return Object.keys(row.values).some(key => key.endsWith('Error'));
}

function buildMotionGroupSummary(rows) {
  const byStep = {};
  for (const row of rows) byStep[row.step] = row;
  const groups = {};
  for (const group of MOTION_GROUPS) {
    const missingSteps = group.requiredSteps.filter(step => !byStep[step]);
    const errorSteps = group.requiredSteps.filter(step => rowHasError(byStep[step]));
    const valid = missingSteps.length === 0 && errorSteps.length === 0 && group.validate(byStep);
    groups[group.name] = {
      ok: valid,
      requiredSteps: group.requiredSteps,
      missingSteps,
      errorSteps,
    };
  }
  return groups;
}

const MOTION_SURVEY_TJS = String.raw`
(function(){
  var lines = [];
  var asText = function(v) {
    if (v === void) return "void";
    return "" + v;
  };
  var errorText = function(e) {
    try {
      if (e !== void && typeof e == "Object" && e.message !== void) return "" + e.message;
    } catch(ignore) {}
    try {
      return asText(e);
    } catch(ignore2) {
      return "unprintable";
    }
  };
  var add = function(targetLines, step, parts) {
    targetLines.add(step + "|" + parts.join("|"));
  };
  var prop = function(parts, name, value) {
    parts.add(name + "=" + (value === void ? "void" : "" + value));
  };
  var propError = function(parts, name, e) {
    var text = "void";
    try {
      if (e !== void && typeof e == "Object" && e.message !== void) text = "" + e.message;
      else text = "" + e;
    } catch(ignore) {
      text = "unprintable";
    }
    parts.add(name + "Error=" + text);
  };
  var addUnique = function(items, value) {
    if (value === void) return;
    var text = "" + value;
    if (text == "" || text == "void") return;
    for (var i = 0; i < items.count; i++) {
      if (items[i] == text) return;
    }
    items.add(text);
  };
  var sourceKeyKnown = function(keys, key) {
    if (key === void) return false;
    var text = "" + key;
    if (text == "" || text == "void") return false;
    for (var i = 0; i < keys.count; i++) {
      if (keys[i] == text) return true;
    }
    return false;
  };
  var isSourceIconKey = function(key) {
    if (key === void) return false;
    return ("" + key).indexOf("src/") == 0;
  };
  var samplePlayer = function(targetLines, addFn, propFn, propErrorFn, step, p) {
    var parts = [];
    try { propFn(parts, "playing", p.playing); } catch(e) { propErrorFn(parts, "playing", e); }
    try { propFn(parts, "allplaying", p.allplaying); } catch(e) { propErrorFn(parts, "allplaying", e); }
    try { propFn(parts, "animating", p.animating); } catch(e) { propErrorFn(parts, "animating", e); }
    try { propFn(parts, "tickCount", p.tickCount); } catch(e) { propErrorFn(parts, "tickCount", e); }
    try { propFn(parts, "currentFrame", p.getCurrentFrame()); } catch(e) { propErrorFn(parts, "currentFrame", e); }
    try { propFn(parts, "frameCount", p.getFrameCount()); } catch(e) { propErrorFn(parts, "frameCount", e); }
    try { propFn(parts, "duration", p.getDuration()); } catch(e) { propErrorFn(parts, "duration", e); }
    try { propFn(parts, "modelWidth", p.getModelWidth()); } catch(e) { propErrorFn(parts, "modelWidth", e); }
    try { propFn(parts, "modelHeight", p.getModelHeight()); } catch(e) { propErrorFn(parts, "modelHeight", e); }
    try { propFn(parts, "chara", p.chara); } catch(e) { propErrorFn(parts, "chara", e); }
    try { propFn(parts, "motion", p.motion); } catch(e) { propErrorFn(parts, "motion", e); }
    try {
      var list = p.getMotionList();
      propFn(parts, "motionListCount", list !== void ? list.count : "void");
      if (list !== void && list.count > 0) propFn(parts, "firstMotion", list[0]);
    } catch(e) { propErrorFn(parts, "motionList", e); }
    addFn(targetLines, step, parts);
  };
  try {
    try {
      Plugins.link("motionplayer.dll");
      add(lines, "plugin", ["linked=1", "motionType=" + asText(typeof Motion)]);
    } catch(e) {
      add(lines, "plugin", ["linked=0", "error=" + errorText(e)]);
    }

    var rm = new Motion.ResourceManager(Window.mainWindow, 1);
    var resource = void;
    try {
      resource = rm.load("title.psb");
      var parts = [];
      try { prop(parts, "valid", resource.valid); } catch(e) { propError(parts, "valid", e); }
      try { prop(parts, "parsed", resource.parsed); } catch(e) { propError(parts, "parsed", e); }
      try { prop(parts, "byteSize", resource.byteSize); } catch(e) { propError(parts, "byteSize", e); }
      try { prop(parts, "chara", resource.chara); } catch(e) { propError(parts, "chara", e); }
      try { prop(parts, "motion", resource.motion); } catch(e) { propError(parts, "motion", e); }
      try { prop(parts, "motionCount", resource.motionCount); } catch(e) { propError(parts, "motionCount", e); }
      try { prop(parts, "objectCount", resource.objectCount); } catch(e) { propError(parts, "objectCount", e); }
      add(lines, "resource.load", parts);
    } catch(e) { lines.add("resource.load|error=" + e); }

    try {
      add(lines, "resource.manager", [
        "modelCount=" + asText(rm.getModelCount()),
        "isLoaded0=" + asText(rm.isLoaded(0)),
        "motionCount0=" + asText(rm.getModelMotionCount(0)),
        "motionName0=" + asText(rm.getModelMotionName(0, 0)),
        "variableCount0=" + asText(rm.getModelVariableCount(0))
      ]);
    } catch(e) { lines.add("resource.manager|error=" + e); }

    var dumpPaths = ["title.psb", "main.psb", "config.psb", "save_ui.psb", "extra.psb"];
    var dumpLabels = ["title", "main", "config", "save_ui", "extra"];
    for (var dumpIndex = 0; dumpIndex < dumpPaths.count; dumpIndex++) {
      var dumpPath = dumpPaths[dumpIndex];
      var dumpLabel = dumpLabels[dumpIndex];
      try {
        rm.load(dumpPath);
        var dump = rm.getResourceDump(-1);
        var firstObjectName = "void";
        var firstObjectMotionCount = "void";
        var firstMotionName = "void";
        var firstMotionNodes = "void";
        var firstMotionRefs = "void";
        var firstTimelineName = "void";
        var firstTimelineVars = "void";
        var firstLayoutName = "void";
        var firstLayoutRect = "void";
        var firstLayoutContext = "void";
        var firstSourceKey = "void";
        var firstRenderMethod = "void";
        var firstRenderMethodSource = "void";
        var firstAttachment = "void";
        var graphBuilt = "void";
        var graphNodeCount = "void";
        var graphMotionRefCount = "void";
        var graphResolvedMotionRefCount = "void";
        var graphUnresolvedMotionRefCount = "void";
        var graphExternalMotionRefCount = "void";
        var graphSourceIconCount = "void";
        var graphSourceAliasCount = "void";
        var graphSourceKeysUsedCount = "void";
        var graphSourceKeysResolvedCount = "void";
        var graphSourceKeysUnresolvedCount = "void";
        var graphLayoutWithObjectCount = "void";
        var graphLayoutWithMotionCount = "void";
        var graphLayoutWithSourceKeyCount = "void";
        var graphLayoutWithRenderMethodLinkCount = "void";
        var graphRenderMethodCount = "void";
        var graphRenderMethodWithSourceKeyCount = "void";
        var graphRenderMethodLinkedLayoutCount = "void";
        var firstUnresolvedSourceKey = "void";
        var unresolvedSourceKeySampleCount = "0";
        try {
          if (dump.objects !== void && dump.objects.count > 0) {
            var firstObject = dump.objects[0];
            firstObjectName = asText(firstObject.name);
            firstObjectMotionCount = asText(firstObject.motionCount);
          }
          if (dump.motions !== void && dump.motions.count > 0) {
            var firstMotion = dump.motions[0];
            firstMotionName = asText(firstMotion.objectName) + "/" + asText(firstMotion.name);
            if (firstMotion.nodes !== void) firstMotionNodes = asText(firstMotion.nodes.count);
            if (firstMotion.motionRefs !== void) firstMotionRefs = asText(firstMotion.motionRefs.count);
          }
          if (dump.timelines !== void && dump.timelines.count > 0) {
            var firstTimeline = dump.timelines[0];
            firstTimelineName = asText(firstTimeline.label);
            if (firstTimeline.variables !== void) firstTimelineVars = asText(firstTimeline.variables.count);
          }
          if (dump.layouts !== void && dump.layouts.count > 0) {
            var firstLayout = dump.layouts[0];
            firstLayoutName = asText(firstLayout.name);
            firstLayoutRect =
              asText(firstLayout.left) + "," + asText(firstLayout.top) + "," +
              asText(firstLayout.width) + "," + asText(firstLayout.height);
            firstLayoutContext =
              asText(firstLayout.contextObjectName) + "/" + asText(firstLayout.contextMotionName);
          }
          if (dump.sourceIcons !== void && dump.sourceIcons.count > 0) {
            firstSourceKey = asText(dump.sourceIcons[0].canonicalKey);
          }
          if (dump.renderMethods !== void && dump.renderMethods.count > 0) {
            var firstRm = dump.renderMethods[0];
            firstRenderMethod = asText(firstRm.label);
            firstRenderMethodSource = asText(firstRm.sourceKey);
          }
          if (dump.attachmentRefs !== void && dump.attachmentRefs.count > 0) {
            var firstRef = dump.attachmentRefs[0];
            firstAttachment =
              asText(firstRef.ownerObjectName) + "/" + asText(firstRef.ownerMotionName) +
              "->" + asText(firstRef.refObjectName) + "/" + asText(firstRef.refMotionName) +
              ":resolved=" + asText(firstRef.resolved) +
              ":external=" + asText(firstRef.external);
          }
          if (dump.objectGraph !== void) {
            graphBuilt = asText(dump.objectGraph.graphBuilt);
            graphNodeCount = asText(dump.objectGraph.nodeCount);
            graphMotionRefCount = asText(dump.objectGraph.motionRefCount);
            graphResolvedMotionRefCount = asText(dump.objectGraph.resolvedMotionRefCount);
            graphUnresolvedMotionRefCount = asText(dump.objectGraph.unresolvedMotionRefCount);
            graphExternalMotionRefCount = asText(dump.objectGraph.externalMotionRefCount);
            graphSourceIconCount = asText(dump.objectGraph.sourceIconCount);
            graphSourceAliasCount = asText(dump.objectGraph.sourceAliasCount);
            graphSourceKeysUsedCount = asText(dump.objectGraph.sourceKeysUsedCount);
            graphSourceKeysResolvedCount = asText(dump.objectGraph.sourceKeysResolvedCount);
            graphSourceKeysUnresolvedCount = asText(dump.objectGraph.sourceKeysUnresolvedCount);
            graphLayoutWithObjectCount = asText(dump.objectGraph.layoutWithObjectCount);
            graphLayoutWithMotionCount = asText(dump.objectGraph.layoutWithMotionCount);
            graphLayoutWithSourceKeyCount = asText(dump.objectGraph.layoutWithSourceKeyCount);
            graphLayoutWithRenderMethodLinkCount = asText(dump.objectGraph.layoutWithRenderMethodLinkCount);
            graphRenderMethodCount = asText(dump.objectGraph.renderMethodCount);
            graphRenderMethodWithSourceKeyCount = asText(dump.objectGraph.renderMethodWithSourceKeyCount);
            graphRenderMethodLinkedLayoutCount = asText(dump.objectGraph.renderMethodLinkedLayoutCount);
          }
          var knownSourceKeys = [];
          if (dump.sourceIcons !== void) {
            for (var si = 0; si < dump.sourceIcons.count; si++) {
              var sourceIcon = dump.sourceIcons[si];
              addUnique(knownSourceKeys, sourceIcon.key);
              addUnique(knownSourceKeys, sourceIcon.canonicalKey);
              addUnique(knownSourceKeys, sourceIcon.name);
            }
          }
          var usedSourceKeys = [];
          if (dump.layouts !== void) {
            for (var li = 0; li < dump.layouts.count; li++) {
              if (isSourceIconKey(dump.layouts[li].sourceKey)) {
                addUnique(usedSourceKeys, dump.layouts[li].sourceKey);
              }
            }
          }
          if (dump.renderMethods !== void) {
            for (var ri = 0; ri < dump.renderMethods.count; ri++) {
              if (isSourceIconKey(dump.renderMethods[ri].sourceKey)) {
                addUnique(usedSourceKeys, dump.renderMethods[ri].sourceKey);
              }
            }
          }
          var unresolvedSamples = [];
          for (var ui = 0; ui < usedSourceKeys.count; ui++) {
            if (sourceKeyKnown(knownSourceKeys, usedSourceKeys[ui])) continue;
            addUnique(unresolvedSamples, usedSourceKeys[ui]);
            if (firstUnresolvedSourceKey == "void") firstUnresolvedSourceKey = usedSourceKeys[ui];
            if (unresolvedSamples.count >= 8) break;
          }
          unresolvedSourceKeySampleCount = asText(unresolvedSamples.count);
        } catch(ignore) {}
        lines.add(
          "resource.dump." + dumpLabel +
          "|valid=" + asText(dump.valid) +
          "|parsed=" + asText(dump.parsed) +
          "|spec=" + asText(dump.spec) +
          "|hasMetadata=" + asText(dump.hasMetadata) +
          "|objectCount=" + asText(dump.objectCount) +
          "|motionCount=" + asText(dump.motionCount) +
          "|variableCount=" + asText(dump.variableCount) +
          "|timelineCount=" + asText(dump.timelineCount) +
          "|layoutCount=" + asText(dump.layoutCount) +
          "|firstObject=" + firstObjectName +
          "|firstObjectMotionCount=" + firstObjectMotionCount +
          "|firstMotion=" + firstMotionName +
          "|firstMotionNodes=" + firstMotionNodes +
          "|firstMotionRefs=" + firstMotionRefs +
          "|firstTimeline=" + firstTimelineName +
          "|firstTimelineVars=" + firstTimelineVars +
          "|firstLayout=" + firstLayoutName +
          "|firstLayoutRect=" + firstLayoutRect +
          "|firstLayoutContext=" + firstLayoutContext
        );
        lines.add(
          "resource.objectGraph." + dumpLabel +
          "|valid=" + asText(dump.valid) +
          "|parsed=" + asText(dump.parsed) +
          "|graphBuilt=" + graphBuilt +
          "|objectCount=" + asText(dump.objectCount) +
          "|motionCount=" + asText(dump.motionCount) +
          "|nodeCount=" + graphNodeCount +
          "|motionRefCount=" + graphMotionRefCount +
          "|resolvedMotionRefCount=" + graphResolvedMotionRefCount +
          "|unresolvedMotionRefCount=" + graphUnresolvedMotionRefCount +
          "|externalMotionRefCount=" + graphExternalMotionRefCount +
          "|sourceIconCount=" + graphSourceIconCount +
          "|sourceAliasCount=" + graphSourceAliasCount +
          "|sourceKeysUsedCount=" + graphSourceKeysUsedCount +
          "|sourceKeysResolvedCount=" + graphSourceKeysResolvedCount +
          "|sourceKeysUnresolvedCount=" + graphSourceKeysUnresolvedCount +
          "|layoutCount=" + asText(dump.layoutCount) +
          "|layoutWithObjectCount=" + graphLayoutWithObjectCount +
          "|layoutWithMotionCount=" + graphLayoutWithMotionCount +
          "|layoutWithSourceKeyCount=" + graphLayoutWithSourceKeyCount +
          "|layoutWithRenderMethodLinkCount=" + graphLayoutWithRenderMethodLinkCount +
          "|renderMethodCount=" + graphRenderMethodCount +
          "|renderMethodWithSourceKeyCount=" + graphRenderMethodWithSourceKeyCount +
          "|renderMethodLinkedLayoutCount=" + graphRenderMethodLinkedLayoutCount +
          "|firstSourceKey=" + firstSourceKey +
          "|firstRenderMethod=" + firstRenderMethod +
          "|firstRenderMethodSource=" + firstRenderMethodSource +
          "|firstUnresolvedSourceKey=" + firstUnresolvedSourceKey +
          "|unresolvedSourceKeySampleCount=" + unresolvedSourceKeySampleCount +
          "|firstAttachment=" + firstAttachment
        );
        if (dumpLabel == "title") {
          var rendererPrep = dump.rendererPrep;
          lines.add(
            "resource.rendererPrep.title" +
            "|meshPrepared=" + asText(rendererPrep !== void ? rendererPrep.meshPrepared : "void") +
            "|backend=" + asText(rendererPrep !== void ? rendererPrep.backend : "void") +
            "|layoutCount=" + asText(rendererPrep !== void ? rendererPrep.layoutCount : "void") +
            "|drawItemCount=" + asText(rendererPrep !== void ? rendererPrep.drawItemCount : "void") +
            "|estimatedVertexCount=" + asText(rendererPrep !== void ? rendererPrep.estimatedVertexCount : "void") +
            "|estimatedIndexCount=" + asText(rendererPrep !== void ? rendererPrep.estimatedIndexCount : "void")
          );
        }
      } catch(e) {
        lines.add("resource.dump." + dumpLabel + "|path=" + dumpPath + "|error=" + e);
      }
    }

    var addLayoutProbe = function(targetLines, asTextFn, player, label, name, hitX, hitY, missX, missY) {
      try {
        var layerInfo = player.getLayerGetter(name);
        var leftText = "void";
        var topText = "void";
        var widthText = "void";
        var heightText = "void";
        var contextObjectText = "void";
        var contextMotionText = "void";
        if (layerInfo !== void) {
          try { leftText = asTextFn(layerInfo.left); } catch(eLeft) { leftText = "field-error"; }
          try { topText = asTextFn(layerInfo.top); } catch(eTop) { topText = "field-error"; }
          try { widthText = asTextFn(layerInfo.width); } catch(eWidth) { widthText = "field-error"; }
          try { heightText = asTextFn(layerInfo.height); } catch(eHeight) { heightText = "field-error"; }
          try { contextObjectText = asTextFn(layerInfo.contextObjectName); } catch(eContextObject) { contextObjectText = "field-error"; }
          try { contextMotionText = asTextFn(layerInfo.contextMotionName); } catch(eContextMotion) { contextMotionText = "field-error"; }
        }
        targetLines.add(
          "layout.hit." + label + "." + name +
          "|getter=" + (layerInfo !== void ? "1" : "0") +
          "|left=" + leftText +
          "|top=" + topText +
          "|width=" + widthText +
          "|height=" + heightText +
          "|context=" + (layerInfo !== void ? contextObjectText + "/" + contextMotionText : "void") +
          "|hit=" + asTextFn(player.contains(name, hitX, hitY)) +
          "|miss=" + asTextFn(player.contains(name, missX, missY))
        );
      } catch(e) {
        targetLines.add("layout.hit." + label + "." + name + "|error=" + e);
      }
    };

    try {
      var titleLayoutPlayer = new Motion.Player(rm);
      titleLayoutPlayer.load("title.psb");
      titleLayoutPlayer.chara = "TITLE";
      titleLayoutPlayer.motion = "show";
      var titleGetter = titleLayoutPlayer.getLayerGetter("bt_start");
      lines.add(
        "layout.hit.title.bt_start" +
        "|getter=" + (titleGetter !== void ? "1" : "0") +
        "|left=" + (titleGetter !== void ? asText(titleGetter.left) : "void") +
        "|top=" + (titleGetter !== void ? asText(titleGetter.top) : "void") +
        "|width=" + (titleGetter !== void ? asText(titleGetter.width) : "void") +
        "|height=" + (titleGetter !== void ? asText(titleGetter.height) : "void") +
        "|context=" + (titleGetter !== void ? asText(titleGetter.contextObjectName) + "/" + asText(titleGetter.contextMotionName) : "void") +
        "|hitStart=" + asText(titleLayoutPlayer.contains("bt_start", 1153, 453)) +
        "|hitMiss=" + asText(titleLayoutPlayer.contains("bt_start", 513, 360))
      );
    } catch(e) {
      lines.add("layout.hit.title.bt_start|error=" + e);
    }

    try {
      var titleButtonPlayer = new Motion.Player(rm);
      titleButtonPlayer.load("title.psb");
      titleButtonPlayer.chara = "TITLE";
      titleButtonPlayer.motion = "show";
      addLayoutProbe(lines, asText, titleButtonPlayer, "title", "bt_load", 1153, 501, 513, 360);
      addLayoutProbe(lines, asText, titleButtonPlayer, "title", "bt_extra", 1153, 549, 513, 360);
      addLayoutProbe(lines, asText, titleButtonPlayer, "title", "bt_config", 1153, 596, 513, 360);
      addLayoutProbe(lines, asText, titleButtonPlayer, "title", "bt_exit", 1153, 644, 513, 360);
    } catch(e) {
      lines.add("layout.hit.title.buttons|error=" + e);
    }

    try {
      var mainLayoutPlayer = new Motion.Player(rm);
      mainLayoutPlayer.load("main.psb");
      mainLayoutPlayer.chara = "MSGWIN";
      mainLayoutPlayer.motion = "menubar";
      var systemGetter = mainLayoutPlayer.getLayerGetter("bt_system");
      lines.add(
        "layout.hit.main.bt_system" +
        "|getter=" + (systemGetter !== void ? "1" : "0") +
        "|left=" + (systemGetter !== void ? asText(systemGetter.left) : "void") +
        "|top=" + (systemGetter !== void ? asText(systemGetter.top) : "void") +
        "|width=" + (systemGetter !== void ? asText(systemGetter.width) : "void") +
        "|height=" + (systemGetter !== void ? asText(systemGetter.height) : "void") +
        "|context=" + (systemGetter !== void ? asText(systemGetter.contextObjectName) + "/" + asText(systemGetter.contextMotionName) : "void") +
        "|hitSystem=" + asText(mainLayoutPlayer.contains("bt_system", 1090, 690)) +
        "|hitSave=" + asText(mainLayoutPlayer.contains("bt_system", 824, 690))
      );
    } catch(e) {
      lines.add("layout.hit.main.bt_system|error=" + e);
    }

    try {
      var holdLayoutPlayer = new Motion.Player(rm);
      holdLayoutPlayer.load("main.psb");
      holdLayoutPlayer.chara = "MSGWIN";
      holdLayoutPlayer.motion = "menubar";
      var holdGetter = holdLayoutPlayer.getLayerGetter("bt_hold_off");
      lines.add(
        "layout.hit.main.bt_hold_off" +
        "|getter=" + (holdGetter !== void ? "1" : "0") +
        "|left=" + (holdGetter !== void ? asText(holdGetter.left) : "void") +
        "|top=" + (holdGetter !== void ? asText(holdGetter.top) : "void") +
        "|width=" + (holdGetter !== void ? asText(holdGetter.width) : "void") +
        "|height=" + (holdGetter !== void ? asText(holdGetter.height) : "void") +
        "|context=" + (holdGetter !== void ? asText(holdGetter.contextObjectName) + "/" + asText(holdGetter.contextMotionName) : "void") +
        "|hitHold=" + asText(holdLayoutPlayer.contains("bt_hold_off", 764, 690)) +
        "|hitLocal=" + asText(holdLayoutPlayer.contains("bt_hold_off", 637, 356))
      );
    } catch(e) {
      lines.add("layout.hit.main.bt_hold_off|error=" + e);
    }

    try {
      var mainButtonPlayer = new Motion.Player(rm);
      mainButtonPlayer.load("main.psb");
      mainButtonPlayer.chara = "MSGWIN";
      mainButtonPlayer.motion = "menubar";
      addLayoutProbe(lines, asText, mainButtonPlayer, "main", "bt_save", 824, 690, 1090, 690);
      addLayoutProbe(lines, asText, mainButtonPlayer, "main", "bt_load", 876, 690, 1090, 690);
      addLayoutProbe(lines, asText, mainButtonPlayer, "main", "bt_qsave", 945, 690, 824, 690);
      addLayoutProbe(lines, asText, mainButtonPlayer, "main", "bt_qload", 1018, 690, 824, 690);
    } catch(e) {
      lines.add("layout.hit.main.buttons|error=" + e);
    }

    var p = new Motion.Player(rm);
    try { p.load("title.psb"); } catch(e) { lines.add("player.load|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.initial", p);

    var selectedMotion = "hide";
    try {
      var modelMotion = rm.getModelMotionName(0, 0);
      if (modelMotion !== void && ("" + modelMotion).length > 0) selectedMotion = modelMotion;
    } catch(e) {}
    try { p.play(selectedMotion); add(lines, "player.play.call", ["motion=" + asText(selectedMotion), "ok=1"]); }
    catch(e) { lines.add("player.play.call|motion=" + selectedMotion + "|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterPlay", p);

    try { p.progress(16); add(lines, "player.progress16.call", ["ok=1"]); }
    catch(e) { lines.add("player.progress16.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterProgress16", p);

    try {
      var pausedBefore = p.tickCount;
      p.paused = true;
      p.progress(100);
      add(lines, "player.pausedProgress.call", [
        "before=" + asText(pausedBefore),
        "after=" + asText(p.tickCount),
        "ok=1"
      ]);
    } catch(e) { lines.add("player.pausedProgress.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterPausedProgress", p);

    try {
      p.paused = false;
      p.timeScale = 2.0;
      var scaleBefore = p.tickCount;
      p.progress(20);
      add(lines, "player.timeScaleProgress.call", [
        "before=" + asText(scaleBefore),
        "after=" + asText(p.tickCount),
        "timeScale=" + asText(p.timeScale),
        "ok=1"
      ]);
    } catch(e) { lines.add("player.timeScaleProgress.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterTimeScaleProgress", p);

    try { p.setCurrentFrame(-5); add(lines, "player.setFrameNegative.call", ["ok=1"]); }
    catch(e) { lines.add("player.setFrameNegative.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterSetFrameNegative", p);

    try { p.setCurrentFrame(9999); add(lines, "player.setFrameClamp.call", ["ok=1"]); }
    catch(e) { lines.add("player.setFrameClamp.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterSetFrameClamp", p);

    try {
      var duration = p.getDuration();
      var speed = p.speed;
      var advance = duration > 0 ? (duration + 1) * speed : 10000;
      p.progress(advance);
      add(lines, "player.progressToEnd.call", ["duration=" + asText(duration), "speed=" + asText(speed), "advance=" + asText(advance), "ok=1"]);
    } catch(e) { lines.add("player.progressToEnd.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterProgressToEnd", p);

    try {
      var cmds1 = p.getCommandList();
      var cmdType = "void";
      var cmdName = "void";
      if (cmds1 !== void && cmds1.count > 0) {
        cmdType = asText(cmds1[0].type);
        cmdName = asText(cmds1[0].name);
      }
      var cmds2 = p.getCommandList();
      add(lines, "player.commandList.afterEnd", [
        "count1=" + asText(cmds1 !== void ? cmds1.count : "void"),
        "type1=" + cmdType,
        "name1=" + cmdName,
        "count2=" + asText(cmds2 !== void ? cmds2.count : "void")
      ]);
    } catch(e) { lines.add("player.commandList.afterEnd|error=" + e); }

    var pSync = new Motion.Player(rm);
    try { pSync.load("title.psb"); } catch(e) { lines.add("player.sync.load|error=" + e); }
    try { pSync.play(selectedMotion); add(lines, "player.sync.play.call", ["motion=" + asText(selectedMotion), "ok=1"]); }
    catch(e) { lines.add("player.sync.play.call|motion=" + selectedMotion + "|error=" + e); }
    try { pSync.skipToSync(); add(lines, "player.skipToSync.call", ["ok=1"]); }
    catch(e) { lines.add("player.skipToSync.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterSkipToSync", pSync);

    try { p.skip(); add(lines, "player.skip.call", ["ok=1"]); }
    catch(e) { lines.add("player.skip.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterSkip", p);

    try { p.stop(); add(lines, "player.stop.call", ["ok=1"]); }
    catch(e) { lines.add("player.stop.call|error=" + e); }
    samplePlayer(lines, add, prop, propError, "player.afterStop", p);

    try {
      var pSet = new Motion.Player(rm);
      var opts = %[];
      opts.motionKey = "title.psb";
      opts.chara = "TITLE";
      opts.motion = "show";
      pSet.setMotion(opts);
      samplePlayer(lines, add, prop, propError, "player.afterSetMotionObject", pSet);
      pSet.setMotion("hide");
      samplePlayer(lines, add, prop, propError, "player.afterSetMotionString", pSet);
    } catch(e) {
      lines.add("player.setMotion.semantic|error=" + e);
    }

    try {
      var pVar = new Motion.Player(rm);
      pVar.load("title.psb");
      pVar.setVariable("diag_var", 3.5);
      pVar.setVariableRange("diag_var", -1.0, 9.0);
      pVar.setVariable("diag_var", 99.0);
      var keys = pVar.variableKeys;
      var frames = pVar.getVariableFrameList("diag_var");
      lines.add(
        "player.variable.semantic" +
        "|value=" + asText(pVar.getVariable("diag_var")) +
        "|min=" + asText(pVar.getVariableMin("diag_var")) +
        "|max=" + asText(pVar.getVariableMax("diag_var")) +
        "|keys=" + asText(keys !== void ? keys.count : "void") +
        "|frames=" + asText(frames !== void ? frames.count : "void")
      );
    } catch(e) {
      lines.add("player.variable.semantic|error=" + e);
    }

    try {
      var pTl = new Motion.Player(rm);
      pTl.load("title.psb");
      pTl.playTimeline("diag_timeline");
      pTl.setTimelineBlendRatio("diag_timeline", 0.5, 12, 3);
      var playingAny = pTl.getTimelinePlaying();
      var playingNamed = pTl.getTimelinePlaying("diag_timeline");
      var info = pTl.getPlayingTimelineInfoList();
      var firstLabel = "void";
      var firstBlend = "void";
      var firstFlags = "void";
      if (info !== void && info.count > 0) firstLabel = asText(info[0].label);
      if (info !== void && info.count > 0) firstBlend = asText(info[0].blendRatio);
      if (info !== void && info.count > 0) firstFlags = asText(info[0].flags);
      pTl.stopTimeline("diag_timeline");
      var playingAfterStop = pTl.getTimelinePlaying("diag_timeline");
      pTl.fadeInTimeline("diag_timeline");
      var playingAfterFadeIn = pTl.getTimelinePlaying("diag_timeline");
      pTl.fadeOutTimeline("diag_timeline");
      var playingAfterFadeOut = pTl.getTimelinePlaying("diag_timeline");
      var mainLabels = pTl.getMainTimelineLabelList();
      var diffLabels = pTl.getDiffTimelineLabelList();
      lines.add(
        "player.timeline.semantic" +
        "|playingAny=" + asText(playingAny) +
        "|playingNamed=" + asText(playingNamed) +
        "|infoCount=" + asText(info !== void ? info.count : "void") +
        "|firstLabel=" + firstLabel +
        "|firstBlend=" + firstBlend +
        "|firstFlags=" + firstFlags +
        "|afterStop=" + asText(playingAfterStop) +
        "|afterFadeIn=" + asText(playingAfterFadeIn) +
        "|afterFadeOut=" + asText(playingAfterFadeOut) +
        "|mainLabels=" + asText(mainLabels !== void ? mainLabels.count : "void") +
        "|diffLabels=" + asText(diffLabels !== void ? diffLabels.count : "void")
      );
    } catch(e) {
      lines.add("player.timeline.semantic|error=" + e);
    }

    try {
      var pRuntime = new Motion.Player(rm);
      pRuntime.load("title.psb");
      var transform = %[];
      transform.x = 12;
      transform.y = 34;
      transform.zoomX = 1.5;
      transform.zoomY = 0.75;
      transform.angleDeg = 9;
      transform.opacity = 123;
      transform.visible = true;
      pRuntime.setTransform(transform);
      pRuntime.setDrawAffineTranslateMatrix(1, 2, 3, 4, 5, 6);
      pRuntime.setCameraOffset(640, 360);
      pRuntime.initPhysics(%["kind" => "diag"]);
      pRuntime.setPhysicsGravity(7, 8);
      pRuntime.setPhysicsWind(9, 10);
      pRuntime.setOuterForce("shake", 11, 12);
      pRuntime.startWind(0, 100, 0.5, 2, 4);
      pRuntime.progress(1000);
      var stateRuntime = pRuntime.serialize();
      var outerCount = stateRuntime.outerForces !== void ? stateRuntime.outerForces.count : "void";
      var windActive = stateRuntime.windState !== void ? stateRuntime.windState.active : "void";
      var affineTx = stateRuntime.affineMatrix !== void ? stateRuntime.affineMatrix.tx : "void";
      var pAssigned = new Motion.Player(rm);
      pAssigned.assign(pRuntime);
      var assigned = pAssigned.serialize();
      lines.add(
        "player.runtime.semantic" +
        "|coord=" + asText(pRuntime.getCoord().x) + "," + asText(pRuntime.getCoord().y) +
        "|scale=" + asText(pRuntime.getScale()) +
        "|opacity=" + asText(pRuntime.opacity) +
        "|color=" + asText(pRuntime.color) +
        "|wind=" + asText(pRuntime.wind) +
        "|windActive=" + asText(windActive) +
        "|outerCount=" + asText(outerCount) +
        "|gravity=" + asText(stateRuntime.physicsGravityX) + "," + asText(stateRuntime.physicsGravityY) +
        "|physicsWind=" + asText(stateRuntime.physicsWindX) + "," + asText(stateRuntime.physicsWindY) +
        "|affineTx=" + asText(affineTx) +
        "|assignedCoord=" + asText(pAssigned.getCoord().x) + "," + asText(pAssigned.getCoord().y) +
        "|assignedOuterCount=" + asText(assigned.outerForces !== void ? assigned.outerForces.count : "void")
      );
    } catch(e) {
      lines.add("player.runtime.semantic|error=" + e);
    }

    try {
      var pSave = new Motion.Player(rm);
      pSave.load("title.psb");
      pSave.play("hide");
      pSave.progress(40);
      pSave.setVariableRange("diag_saved", 1.0, 4.0);
      pSave.setVariable("diag_saved", 3.0);
      pSave.playTimeline("diag_saved_timeline");
      pSave.setTimelineBlendRatio("diag_saved_timeline", 0.25, 8, 2);
      var state = pSave.serialize();
      var pRestore = new Motion.Player(rm);
      pRestore.unserialize(state);
      var restoredInfo = pRestore.getPlayingTimelineInfoList();
      var restoredBlend = "void";
      if (restoredInfo !== void && restoredInfo.count > 0) restoredBlend = asText(restoredInfo[0].blendRatio);
      lines.add(
        "player.serialize.semantic" +
        "|motionKey=" + asText(pRestore.motionKey) +
        "|motion=" + asText(pRestore.motion) +
        "|chara=" + asText(pRestore.chara) +
        "|tickCount=" + asText(pRestore.tickCount) +
        "|variable=" + asText(pRestore.getVariable("diag_saved")) +
        "|timelinePlaying=" + asText(pRestore.getTimelinePlaying("diag_saved_timeline")) +
        "|timelineBlend=" + restoredBlend
      );
    } catch(e) {
      lines.add("player.serialize.semantic|error=" + e);
    }

    try {
      var pIdentity = new Motion.Player(rm);
      pIdentity.load("save_ui.psb");
      var slotGetter = pIdentity.getLayerGetter("slot");
      var slotMotion = slotGetter !== void ? slotGetter.motion : void;
      var slotShape = slotGetter !== void ? slotGetter.shape : void;
      var missingGetter = pIdentity.getLayerGetter("diag_missing_layer");
      pIdentity.setMotionVariable("slot/slot01/diag_value", 6.25);
      var assignedSource = new Motion.Player(rm);
      assignedSource.load("main.psb");
      assignedSource.chara = "MSGWIN";
      assignedSource.motion = "menubar";
      var assignedTarget = new Motion.Player(rm);
      assignedTarget.assign(assignedSource);
      var assignedGetter = assignedTarget.getLayerGetter("bt_save");
      lines.add(
        "player.identity.semantic" +
        "|slotGetter=" + asText(slotGetter !== void ? 1 : 0) +
        "|motionType=" + asText(slotMotion !== void ? typeof slotMotion : "void") +
        "|shapeType=" + asText(slotShape !== void ? typeof slotShape : "void") +
        "|directMotionVariableGetter=" + asText(typeof pIdentity.getMotionVariable == "Object" ? 1 : 0) +
        "|missingGetter=" + asText(missingGetter === void ? 1 : 0) +
        "|directValue=" + asText(pIdentity.getMotionVariable("slot/slot01/diag_value")) +
        "|assignedGetter=" + asText(assignedGetter !== void ? 1 : 0)
      );
    } catch(e) {
      lines.add("player.identity.semantic|error=" + e);
    }

    try {
      var pLife = new Motion.Player(rm);
      pLife.load("title.psb");
      pLife.play(selectedMotion);
      var startPlaying = pLife.playing ? 1 : 0;
      var startAllplaying = pLife.allplaying ? 1 : 0;
      var startMotionPlaying = pLife.motionPlaying ? 1 : 0;
      var startCheckStop = pLife.checkStopMotion() ? 1 : 0;
      var lifeDuration = pLife.getDuration();
      var lifeSpeed = pLife.speed;
      var lifeAdvance = lifeDuration > 0 ? (lifeDuration + 1) * lifeSpeed : 10000;
      pLife.progress(lifeAdvance);
      var endPlaying = pLife.playing ? 1 : 0;
      var endAllplaying = pLife.allplaying ? 1 : 0;
      var endMotionPlaying = pLife.motionPlaying ? 1 : 0;
      var endCheckStop = pLife.checkStopMotion() ? 1 : 0;
      var endCommands1 = pLife.getCommandList();
      var endCommandType1 = "void";
      if (endCommands1 !== void && endCommands1.count > 0) endCommandType1 = asText(endCommands1[0].type);
      var endCommands2 = pLife.getCommandList();
      pLife.play(selectedMotion);
      pLife.stop();
      var stopCheckStop = pLife.checkStopMotion() ? 1 : 0;
      var stopCommands = pLife.getCommandList();
      lines.add(
        "player.motionLifecycle.semantic" +
        "|startPlaying=" + startPlaying +
        "|startAllplaying=" + startAllplaying +
        "|startMotionPlaying=" + startMotionPlaying +
        "|startCheckStop=" + startCheckStop +
        "|endPlaying=" + endPlaying +
        "|endAllplaying=" + endAllplaying +
        "|endMotionPlaying=" + endMotionPlaying +
        "|endCheckStop=" + endCheckStop +
        "|endCommandCount1=" + asText(endCommands1 !== void ? endCommands1.count : "void") +
        "|endCommandType1=" + endCommandType1 +
        "|endCommandCount2=" + asText(endCommands2 !== void ? endCommands2.count : "void") +
        "|stopCheckStop=" + stopCheckStop +
        "|stopCommandCount=" + asText(stopCommands !== void ? stopCommands.count : "void")
      );
    } catch(e) {
      lines.add("player.motionLifecycle.semantic|error=" + e);
    }

    try {
      var pCompat = new Motion.Player(rm);
      pCompat.load("title.psb");
      pCompat.setMotionVariable("diag/cache", 4.5);
      var compatLayer = %[];
      compatLayer._motionCommandList = [];
      compatLayer._motionLastTick = void;
      compatLayer._motionPlaying = false;
      compatLayer.stopCount = 0;
      compatLayer.updateCount = 0;
      compatLayer.commandStopSeen = 0;
      compatLayer.commandCleared = 0;
      var tryMissingMotionPlaying = Scripts.tryPropGet(%[], "_motionPlaying", false) ? 1 : 0;
      pCompat.play(selectedMotion);
      Scripts.propSet(compatLayer, "_motionPlaying", true);
      compatLayer._motionLastTick = 0;
      pCompat.progress(0);
      var compatDuration = pCompat.getDuration();
      var compatAdvance = compatDuration > 0 ? (compatDuration + 1) * pCompat.speed : 10000;
      pCompat.progress(compatAdvance);
      var stopCommands = pCompat.getCommandList();
      if (stopCommands !== void && typeof stopCommands == "Object" && stopCommands.count > 0) {
        compatLayer.commandStopSeen = stopCommands[0].type == "stop" ? 1 : 0;
        compatLayer._motionCommandList = stopCommands;
        compatLayer.updateCount++;
      }
      if (!pCompat.motionPlaying && Scripts.tryPropGet(compatLayer, "_motionPlaying", false)) {
        Scripts.propSet(compatLayer, "_motionPlaying", false);
        compatLayer.stopCount++;
      }
      var clearCommands = pCompat.getCommandList();
      if (clearCommands !== void && typeof clearCommands == "Object" &&
          compatLayer._motionCommandList !== void && typeof compatLayer._motionCommandList == "Object" &&
          compatLayer._motionCommandList.count > 0 && clearCommands.count == 0) {
        compatLayer.commandCleared = 1;
        compatLayer._motionCommandList = clearCommands;
        compatLayer.updateCount++;
      }
      lines.add(
        "player.scriptCompat.semantic" +
        "|tryMissingMotionPlaying=" + tryMissingMotionPlaying +
        "|missingMemberFallback=1" +
        "|commandStopSeen=" + compatLayer.commandStopSeen +
        "|commandCleared=" + compatLayer.commandCleared +
        "|stopCount=" + compatLayer.stopCount +
        "|updateCount=" + compatLayer.updateCount +
        "|finalSelfMotionPlaying=" + (Scripts.tryPropGet(compatLayer, "_motionPlaying", false) ? 1 : 0) +
        "|finalPlayerPlaying=" + (pCompat.playing ? 1 : 0) +
        "|cachedVariable=" + asText(pCompat.getMotionVariable("diag/cache"))
      );
    } catch(e) {
      lines.add("player.scriptCompat.semantic|error=" + e);
    }

    try {
      var pRenderer = new Motion.Player(rm);
      pRenderer.load("title.psb");
      pRenderer.chara = "TITLE";
      pRenderer.motion = "show";
      pRenderer.meshDivisionRatio = 2.0;
      pRenderer.bustScale = 1.25;
      pRenderer.hairScale = 0.75;
      pRenderer.partsScale = 1.5;
      pRenderer.completionType = "diag";
      pRenderer.setCoord(23, 45);
      pRenderer.setScale(1.2);
      pRenderer.setRotate(0.125);
      var frontBefore = pRenderer.getRendererFrontState();
      var prepBefore = frontBefore.rendererPrep;
      var firstDrawItem = frontBefore.frontDrawItems !== void && frontBefore.frontDrawItems.count > 0 ? frontBefore.frontDrawItems[0] : void;
      var firstObjectState = frontBefore.frontObjectStates !== void && frontBefore.frontObjectStates.count > 0 ? frontBefore.frontObjectStates[0] : void;
      var firstMeshCell = frontBefore.frontMeshCells !== void && frontBefore.frontMeshCells.count > 0 ? frontBefore.frontMeshCells[0] : void;
      var firstMeshCellAlphaEqual = firstMeshCell !== void &&
        firstMeshCell.alpha0 !== void && firstMeshCell.alpha1 !== void &&
        firstMeshCell.alpha2 !== void && firstMeshCell.alpha3 !== void &&
        firstMeshCell.alpha0 === firstMeshCell.alpha1 &&
        firstMeshCell.alpha1 === firstMeshCell.alpha2 &&
        firstMeshCell.alpha2 === firstMeshCell.alpha3 ? 1 : 0;
      var firstMeshCellAlphaVal = firstMeshCell !== void ? firstMeshCell.alpha0 : void;
      var secondMeshCell = frontBefore.frontMeshCells !== void && frontBefore.frontMeshCells.count > 1 ? frontBefore.frontMeshCells[1] : void;
      var scUv0x = secondMeshCell !== void ? secondMeshCell.uv0x : void;
      var scUv0y = secondMeshCell !== void ? secondMeshCell.uv0y : void;
      var scGridX = secondMeshCell !== void ? secondMeshCell.gridX : void;
      var scGridY = secondMeshCell !== void ? secondMeshCell.gridY : void;
      var firstHitShape = frontBefore.frontHitShapes !== void && frontBefore.frontHitShapes.count > 0 ? frontBefore.frontHitShapes[0] : void;
      var firstHitObjectState = frontBefore.frontHitObjectStates !== void && frontBefore.frontHitObjectStates.count > 0 ? frontBefore.frontHitObjectStates[0] : void;
      var semanticItem = void;
      var semanticShape = void;
      try {
        if (frontBefore.frontHitShapes !== void) {
          for (var si = 0; si < frontBefore.frontHitShapes.count; si++) {
            var shape = frontBefore.frontHitShapes[si];
            if (semanticShape === void && shape.hitInteractive) semanticShape = shape;
            if (shape.hitRole == "hit-area" ||
                shape.hitStateClass == "press" || shape.hitStateClass == "hover" || shape.hitStateClass == "active") {
              semanticShape = shape;
              break;
            }
          }
        }
        if (frontBefore.frontDrawItems !== void) {
          for (var di = 0; di < frontBefore.frontDrawItems.count; di++) {
            var item = frontBefore.frontDrawItems[di];
            if (semanticItem === void && item.hitInteractive) semanticItem = item;
            if (item.hitRole == "hit-area" ||
                item.hitStateClass == "press" || item.hitStateClass == "hover" || item.hitStateClass == "active") {
              semanticItem = item;
              break;
            }
          }
        }
       } catch(ignoreSemanticScan) {}
      var firstDrawItemGridContinuityOk = 0;
      var firstDrawItemGridVertexContiguityOk = 0;
      var firstDrawItemAllCellsSameItem = 0;
      if (firstDrawItem !== void && firstMeshCell !== void && secondMeshCell !== void &&
          frontBefore.frontMeshCells !== void &&
          firstDrawItem.meshDivision >= 2 && firstDrawItem.cellCount >= 4) {
        try {
          var fdiv = firstDrawItem.meshDivision;
          var fci = firstDrawItem.firstCellIndex;
          var g01 = frontBefore.frontMeshCells[fci + fdiv];
          var g11 = frontBefore.frontMeshCells[fci + fdiv + 1];
          var h1 = g01.uv1x - g11.uv0x;
          var v0 = firstMeshCell.uv2y - g01.uv0y;
          var v1 = secondMeshCell.uv2y - g11.uv0y;
          firstDrawItemGridContinuityOk = (h1 <= 0.001 && h1 >= -0.001 &&
            v0 <= 0.001 && v0 >= -0.001 &&
            v1 <= 0.001 && v1 >= -0.001) ? 1 : 0;
          var vh = g01.v1x - g11.v0x;
          firstDrawItemGridVertexContiguityOk = (vh <= 0.001 && vh >= -0.001) ? 1 : 0;
          firstDrawItemAllCellsSameItem =
            (firstMeshCell.drawItemIndex == 0 && secondMeshCell.drawItemIndex == 0 &&
             g01.drawItemIndex == 0 && g11.drawItemIndex == 0) ? 1 : 0;
        } catch(ignoreGridScan) {}
      }
      var drawItems = void;
      var meshCells = void;
      var crossItemIndexContiguityOk = 1;
      var crossItemMeshCountMatches = 0;
      var crossItemNoGap = 1;
      var crossItemNoOverlap = 1;
      var crossItemTotalDrawItems = 0;
      var crossItemTotalCells = 0;
      try {
        drawItems = frontBefore.frontDrawItems;
        meshCells = frontBefore.frontMeshCells;
        if (drawItems !== void && meshCells !== void) {
          crossItemTotalDrawItems = drawItems.count;
          for (var di = 0; di < drawItems.count; di++) {
            var item = drawItems[di];
            if (item === void) { crossItemIndexContiguityOk = 0; continue; }
            var fi = item.firstCellIndex;
            var cc = item.cellCount;
            if (fi < 0 || cc <= 0 || fi + cc > meshCells.count) crossItemIndexContiguityOk = 0;
            crossItemTotalCells += cc;
            for (var ci = fi; ci < fi + cc && ci < meshCells.count; ci++) {
              var cell = meshCells[ci];
              if (cell === void || cell.drawItemIndex != di) crossItemIndexContiguityOk = 0;
            }
            if (di + 1 < drawItems.count) {
              var nfi = drawItems[di + 1].firstCellIndex;
              if (nfi >= 0 && nfi != fi + cc) crossItemNoGap = 0;
              if (nfi >= 0 && nfi < fi + cc) crossItemNoOverlap = 0;
            }
          }
          crossItemMeshCountMatches = (crossItemTotalCells == meshCells.count) ? 1 : 0;
        }
      } catch(ignoreCrossItem) {}
      var planExists = 0;
      var planEntryCountMatches = 0;
      var planVertexOffsetsContiguous = 1;
      var planIndexOffsetsContiguous = 1;
      var planMatchesDrawOrder = 1;
      var planVertexTotalMatches = 0;
      var planIndexTotalMatches = 0;
      var planDrawPassCountMatches = 0;
      var consumerDrawOrderValid = 1;
      var consumerAllDrawItemsReachable = 1;
      var consumerCellCoverageOk = 1;
      var consumerTotalVertexCount = 0;
      var consumerTotalIndexCount = 0;
      var consumedFirstCellIndicesValid = 1;
      var consumedVertexRangeExpressible = 1;
      var consumedIndexRangeExpressible = 1;
      var consumedIndexCountMathOk = 1;
      var consumedVertexCountMathOk = 1;
      try {
        var rendererPlan = frontBefore.rendererPlan;
        var drawOrder = frontBefore.drawOrder;
        if (rendererPlan !== void && rendererPlan.count > 0 && drawItems !== void && drawOrder !== void) {
          planExists = 1;
          planEntryCountMatches = (rendererPlan.count == drawItems.count && rendererPlan.count == drawOrder.count) ? 1 : 0;
          planDrawPassCountMatches = (rendererPlan.count == frontBefore.rendererPlanDrawPassCount) ? 1 : 0;
          var runningVertex = 0;
          var runningIndex = 0;
          for (var pi = 0; pi < rendererPlan.count; pi++) {
            var planEntry = rendererPlan[pi];
            if (planEntry === void) { planVertexOffsetsContiguous = 0; continue; }
            if (planEntry.vertexOffset != runningVertex) planVertexOffsetsContiguous = 0;
            if (planEntry.indexOffset != runningIndex) planIndexOffsetsContiguous = 0;
            if (planEntry.drawItemIndex != drawOrder[pi]) planMatchesDrawOrder = 0;
            var di = planEntry.drawItemIndex;
            if (di >= 0 && di < drawItems.count && drawItems[di] !== void) {
              var item2 = drawItems[di];
              if (item2.vertexOffset != planEntry.vertexOffset) planVertexOffsetsContiguous = 0;
              if (item2.indexOffset != planEntry.indexOffset) planIndexOffsetsContiguous = 0;
              if (item2.vertexCount != planEntry.vertexCount) planVertexOffsetsContiguous = 0;
              if (item2.indexCount != planEntry.indexCount) planIndexOffsetsContiguous = 0;
              if (item2.firstCellIndex != planEntry.firstCellIndex) planVertexOffsetsContiguous = 0;
              if (item2.cellCount != planEntry.cellCount) planVertexOffsetsContiguous = 0;
            }
            runningVertex += planEntry.vertexCount;
            runningIndex += planEntry.indexCount;
            if (planEntry.indexCount != planEntry.cellCount * 6) consumedIndexCountMathOk = 0;
            var planDiv = 1;
            for (var dTry = 1; dTry <= 8; dTry++) {
              if (dTry * dTry == planEntry.quadCount) { planDiv = dTry; break; }
              if ((dTry + 1) * (dTry + 1) == planEntry.vertexCount) { planDiv = dTry; break; }
            }
            var expectedVertexCount = (planDiv + 1) * (planDiv + 1);
            if (planEntry.vertexCount != expectedVertexCount) consumedVertexCountMathOk = 0;
            var expectedVertexSlice = "" + planEntry.vertexOffset + "-" + (planEntry.vertexOffset + planEntry.vertexCount - 1);
            if (planEntry.consumedVertexSlice != expectedVertexSlice) consumedVertexRangeExpressible = 0;
            var expectedIndexSlice = "" + planEntry.indexOffset + "-" + (planEntry.indexOffset + planEntry.indexCount - 1);
            if (planEntry.consumedIndexSlice != expectedIndexSlice) consumedIndexRangeExpressible = 0;
            var expectedFirstCellIndices = "" + 0 + "," + 1 + "," + (planDiv + 1) + "," + (planDiv + 1) + "," + 1 + "," + (planDiv + 2);
            if (planEntry.consumedFirstCellLocalIndices != expectedFirstCellIndices) consumedFirstCellIndicesValid = 0;
          }
          planVertexTotalMatches = (runningVertex == frontBefore.rendererPlanVertexCount) ? 1 : 0;
          planIndexTotalMatches = (runningIndex == frontBefore.rendererPlanIndexCount) ? 1 : 0;
          consumerTotalVertexCount = runningVertex;
          consumerTotalIndexCount = runningIndex;
          for (var oi = 0; oi < drawOrder.count; oi++) {
            if (drawOrder[oi] < 0 || drawOrder[oi] >= drawItems.count) consumerDrawOrderValid = 0;
          }
          for (var di2 = 0; di2 < drawItems.count; di2++) {
            var item3 = drawItems[di2];
            if (item3 === void) { consumerAllDrawItemsReachable = 0; continue; }
            if (item3.firstCellIndex < 0 || item3.cellCount <= 0 ||
                item3.firstCellIndex + item3.cellCount > meshCells.count) consumerAllDrawItemsReachable = 0;
          }
          for (var ci = 0; ci < meshCells.count; ci++) {
            var cell2 = meshCells[ci];
            if (cell2 === void || cell2.drawItemIndex < 0 || cell2.drawItemIndex >= drawItems.count) consumerCellCoverageOk = 0;
          }
        }
      } catch(ignorePlan) {}
      var firstDrawItemBufferPositionOk = 0;
      var firstDrawItemBufferUvOk = 0;
      var firstDrawItemBufferAlphaOk = 0;
      var firstDrawItemBufferIndexOk = 0;
      var firstDrawItemBufferSharedVertexOk = 0;
      var firstDrawItemBufferVertexCountMatch = 0;
      var firstDrawItemBufferIndexCountMatch = 0;
      var firstDrawItemBufferVertexCount = 0;
      var firstDrawItemBufferIndexCount = 0;
      var firstDrawItemBufferInteriorPositionOk = 0;
      var firstDrawItemBufferInteriorUvOk = 0;
      var firstDrawItemBufferInteriorAlphaOk = 0;
      var firstDrawItemBufferAllCellsPositionOk = 0;
      var firstDrawItemBufferAllCellsUvOk = 0;
      var multiDrawItemCount = 0;
      var multiDrawItemVertexCountMatch = 1;
      var multiDrawItemIndexCountMatch = 1;
      var multiDrawItemPositionOk = 1;
      var multiDrawItemUvOk = 1;
      var multiDrawItemAlphaOk = 1;
      var multiDrawItemIndexOk = 1;
      var multiDrawItemSharedVertexOk = 1;
      var multiDrawItemInteriorOk = 1;
      var multiDrawItemFirstCellIndicesOk = 1;
      var multiDrawItemOffsetContiguousOk = 1;
      var multiDrawItemSliceMatchOk = 1;
      var multiDrawItemTotalVertexCount = 0;
      var multiDrawItemTotalIndexCount = 0;
      try {
        if (drawItems !== void && meshCells !== void &&
            frontBefore.rendererPlan !== void && frontBefore.rendererPlan.count > 0) {
          var _pe0 = frontBefore.rendererPlan[0];
          var _di0 = _pe0.drawItemIndex;
          if (_di0 >= 0 && _di0 < drawItems.count && drawItems[_di0] !== void) {
            var _it0 = drawItems[_di0];
            var _div = _it0.meshDivision;
            var _fci = _it0.firstCellIndex;
            var _cc = _it0.cellCount;
            if (_div >= 1 && _cc == _div * _div && _fci + _cc <= meshCells.count) {
              var _vp = _div + 1;
              var _totalVerts = _vp * _vp;
              var _totalIdxs = _cc * 6;
              firstDrawItemBufferVertexCount = _totalVerts;
              firstDrawItemBufferIndexCount = _totalIdxs;
              firstDrawItemBufferVertexCountMatch = _totalVerts == _pe0.vertexCount ? 1 : 0;
              firstDrawItemBufferIndexCountMatch = _totalIdxs == _pe0.indexCount ? 1 : 0;
              var _bufPosX = [];
              var _bufPosY = [];
              var _bufUvX = [];
              var _bufUvY = [];
              var _bufAlpha = [];
              var _bufSeen = [];
              var _seenVertexCount = 0;
              var _sharedCornerCount = 0;
              var _positionOk = 1;
              var _uvOk = 1;
              var _alphaOk = 1;
              var _sharedVertexOk = 1;
              var _indexOk = 1;
              var _generatedIndexCount = 0;
              var _generatedFirstCellIndices = "void";
              for (var _gy = 0; _gy < _div; _gy++) {
                for (var _gx = 0; _gx < _div; _gx++) {
                  var _ci = _fci + _gy * _div + _gx;
                  var _c = meshCells[_ci];
                  if (_c === void) {
                    _positionOk = 0;
                    _uvOk = 0;
                    _alphaOk = 0;
                    continue;
                  }
                  if (_c.v0x === void || _c.v0y === void ||
                      _c.v1x === void || _c.v1y === void ||
                      _c.v2x === void || _c.v2y === void ||
                      _c.v3x === void || _c.v3y === void) _positionOk = 0;
                  if (_c.uv0x === void || _c.uv0y === void ||
                      _c.uv1x === void || _c.uv1y === void ||
                      _c.uv2x === void || _c.uv2y === void ||
                      _c.uv3x === void || _c.uv3y === void) _uvOk = 0;
                  if (_c.alpha0 === void || _c.alpha1 === void ||
                      _c.alpha2 === void || _c.alpha3 === void) _alphaOk = 0;
                  var _topLeft = _gy * _vp + _gx;
                  var _topRight = _topLeft + 1;
                  var _bottomLeft = (_gy + 1) * _vp + _gx;
                  var _bottomRight = _bottomLeft + 1;
                  for (var _corner = 0; _corner < 4; _corner++) {
                    var _vid = _topLeft;
                    var _px = _c.v0x;
                    var _py = _c.v0y;
                    var _ux = _c.uv0x;
                    var _uy = _c.uv0y;
                    var _alpha = _c.alpha0;
                    if (_corner == 1) {
                      _vid = _topRight;
                      _px = _c.v1x; _py = _c.v1y;
                      _ux = _c.uv1x; _uy = _c.uv1y;
                      _alpha = _c.alpha1;
                    } else if (_corner == 2) {
                      _vid = _bottomRight;
                      _px = _c.v2x; _py = _c.v2y;
                      _ux = _c.uv2x; _uy = _c.uv2y;
                      _alpha = _c.alpha2;
                    } else if (_corner == 3) {
                      _vid = _bottomLeft;
                      _px = _c.v3x; _py = _c.v3y;
                      _ux = _c.uv3x; _uy = _c.uv3y;
                      _alpha = _c.alpha3;
                    }
                    if (_vid < 0 || _vid >= _totalVerts) {
                      _positionOk = 0;
                      _uvOk = 0;
                      _alphaOk = 0;
                      _sharedVertexOk = 0;
                    } else {
                      if (_px === void || _py === void) _positionOk = 0;
                      if (_ux === void || _uy === void) _uvOk = 0;
                      if (_alpha === void) _alphaOk = 0;
                      if (_bufSeen[_vid] === void) {
                        _bufSeen[_vid] = 1;
                        _seenVertexCount++;
                        _bufPosX[_vid] = _px;
                        _bufPosY[_vid] = _py;
                        _bufUvX[_vid] = _ux;
                        _bufUvY[_vid] = _uy;
                        _bufAlpha[_vid] = _alpha;
                      } else {
                        _sharedCornerCount++;
                        if (_px === void || _py === void ||
                            Math.abs(_bufPosX[_vid] - _px) > 0.01 ||
                            Math.abs(_bufPosY[_vid] - _py) > 0.01) {
                          _positionOk = 0;
                          _sharedVertexOk = 0;
                        }
                        if (_ux === void || _uy === void ||
                            Math.abs(_bufUvX[_vid] - _ux) > 0.001 ||
                            Math.abs(_bufUvY[_vid] - _uy) > 0.001) {
                          _uvOk = 0;
                          _sharedVertexOk = 0;
                        }
                        if (_alpha === void || Math.abs(_bufAlpha[_vid] - _alpha) > 0.001) {
                          _alphaOk = 0;
                          _sharedVertexOk = 0;
                        }
                      }
                    }
                  }
                  if (_topLeft < 0 || _topLeft >= _totalVerts ||
                      _topRight < 0 || _topRight >= _totalVerts ||
                      _bottomLeft < 0 || _bottomLeft >= _totalVerts ||
                      _bottomRight < 0 || _bottomRight >= _totalVerts) _indexOk = 0;
                  if (_generatedIndexCount == 0) {
                    _generatedFirstCellIndices = "" + _topLeft + "," + _topRight + "," + _bottomLeft + "," +
                      _bottomLeft + "," + _topRight + "," + _bottomRight;
                  }
                  _generatedIndexCount += 6;
                }
              }
              firstDrawItemBufferAllCellsPositionOk = _positionOk;
              firstDrawItemBufferAllCellsUvOk = _uvOk;
              firstDrawItemBufferPositionOk =
                (_positionOk && _seenVertexCount == _totalVerts) ? 1 : 0;
              firstDrawItemBufferUvOk =
                (_uvOk && _seenVertexCount == _totalVerts) ? 1 : 0;
              firstDrawItemBufferAlphaOk =
                (_alphaOk && _seenVertexCount == _totalVerts) ? 1 : 0;
              firstDrawItemBufferSharedVertexOk =
                (_sharedVertexOk && _sharedCornerCount > 0 && _seenVertexCount == _totalVerts) ? 1 : 0;
              firstDrawItemBufferIndexOk =
                (_indexOk && _generatedIndexCount == _totalIdxs &&
                 _generatedIndexCount == _pe0.indexCount &&
                 _generatedFirstCellIndices == _pe0.consumedFirstCellLocalIndices) ? 1 : 0;
              if (_div >= 2) {
                var _c00 = meshCells[_fci];
                var _c10 = meshCells[_fci + 1];
                var _c01 = meshCells[_fci + _div];
                var _c11 = meshCells[_fci + _div + 1];
                firstDrawItemBufferInteriorPositionOk = 1;
                firstDrawItemBufferInteriorUvOk = 1;
                firstDrawItemBufferInteriorAlphaOk = 1;
                if (Math.abs(_c00.v2x - _c10.v3x) > 0.01 ||
                    Math.abs(_c00.v2y - _c10.v3y) > 0.01) firstDrawItemBufferInteriorPositionOk = 0;
                if (Math.abs(_c00.v2x - _c01.v1x) > 0.01 ||
                    Math.abs(_c00.v2y - _c01.v1y) > 0.01) firstDrawItemBufferInteriorPositionOk = 0;
                if (Math.abs(_c00.v2x - _c11.v0x) > 0.01 ||
                    Math.abs(_c00.v2y - _c11.v0y) > 0.01) firstDrawItemBufferInteriorPositionOk = 0;
                if (Math.abs(_c10.v0x - _c00.v1x) > 0.01 ||
                    Math.abs(_c10.v0y - _c00.v1y) > 0.01) firstDrawItemBufferInteriorPositionOk = 0;
                if (Math.abs(_c01.v0x - _c00.v3x) > 0.01 ||
                    Math.abs(_c01.v0y - _c00.v3y) > 0.01) firstDrawItemBufferInteriorPositionOk = 0;
                if (Math.abs(_c00.uv2x - _c10.uv3x) > 0.001 ||
                    Math.abs(_c00.uv2y - _c10.uv3y) > 0.001) firstDrawItemBufferInteriorUvOk = 0;
                if (Math.abs(_c00.uv2x - _c01.uv1x) > 0.001 ||
                    Math.abs(_c00.uv2y - _c01.uv1y) > 0.001) firstDrawItemBufferInteriorUvOk = 0;
                if (Math.abs(_c00.uv2x - _c11.uv0x) > 0.001 ||
                    Math.abs(_c00.uv2y - _c11.uv0y) > 0.001) firstDrawItemBufferInteriorUvOk = 0;
                if (Math.abs(_c10.uv0x - _c00.uv1x) > 0.001 ||
                    Math.abs(_c10.uv0y - _c00.uv1y) > 0.001) firstDrawItemBufferInteriorUvOk = 0;
                if (Math.abs(_c01.uv0x - _c00.uv3x) > 0.001 ||
                    Math.abs(_c01.uv0y - _c00.uv3y) > 0.001) firstDrawItemBufferInteriorUvOk = 0;
                if (_c00.alpha2 != _c10.alpha3 ||
                    _c00.alpha2 != _c01.alpha1 ||
                    _c00.alpha2 != _c11.alpha0 ||
                    _c00.alpha1 != _c10.alpha0 ||
                    _c00.alpha3 != _c01.alpha0) firstDrawItemBufferInteriorAlphaOk = 0;
              }
            }
          }
        }
      } catch(ignoreBuf) {}
      try {
        if (drawItems !== void && meshCells !== void &&
            frontBefore.rendererPlan !== void && frontBefore.rendererPlan.count >= 2) {
          var _planItems = frontBefore.rendererPlan;
          var _runVert = 0;
          var _runIdx = 0;
          for (var _pi = 0; _pi < _planItems.count; _pi++) {
            var _pe = _planItems[_pi];
            if (_pe === void) { multiDrawItemOffsetContiguousOk = 0; break; }
            var _di = _pe.drawItemIndex;
            if (_di < 0 || _di >= drawItems.count) break;
            var _it = drawItems[_di];
            var _div = _it.meshDivision;
            var _fci = _it.firstCellIndex;
            var _cc = _it.cellCount;
            if (_div < 1 || _cc != _div * _div || _fci + _cc > meshCells.count) continue;
            if (_pe.vertexOffset != _runVert) multiDrawItemOffsetContiguousOk = 0;
            if (_pe.indexOffset != _runIdx) multiDrawItemOffsetContiguousOk = 0;
            var _vp = _div + 1;
            var _totalVerts = _vp * _vp;
            var _totalIdxs = _cc * 6;
            if (_totalVerts != _pe.vertexCount) multiDrawItemVertexCountMatch = 0;
            if (_totalIdxs != _pe.indexCount) multiDrawItemIndexCountMatch = 0;
            var _mBufPosX = [];
            var _mBufPosY = [];
            var _mBufUvX = [];
            var _mBufUvY = [];
            var _mBufAlpha = [];
            var _mBufSeen = [];
            var _mSeenCount = 0;
            var _mSharedCount = 0;
            var _mItemPosOk = 1;
            var _mItemUvOk = 1;
            var _mItemAlphaOk = 1;
            var _mItemSharedOk = 1;
            var _mItemIdxOk = 1;
            var _mGenIdx = 0;
            var _mGenFirstCellIndices = "void";
            for (var _gy = 0; _gy < _div; _gy++) {
              for (var _gx = 0; _gx < _div; _gx++) {
                var _ci = _fci + _gy * _div + _gx;
                var _c = meshCells[_ci];
                if (_c === void) { _mItemPosOk = 0; _mItemUvOk = 0; _mItemAlphaOk = 0; _mItemSharedOk = 0; continue; }
                if (_c.v0x === void || _c.v0y === void || _c.v1x === void || _c.v1y === void ||
                    _c.v2x === void || _c.v2y === void || _c.v3x === void || _c.v3y === void) _mItemPosOk = 0;
                if (_c.uv0x === void || _c.uv0y === void || _c.uv1x === void || _c.uv1y === void ||
                    _c.uv2x === void || _c.uv2y === void || _c.uv3x === void || _c.uv3y === void) _mItemUvOk = 0;
                if (_c.alpha0 === void || _c.alpha1 === void || _c.alpha2 === void || _c.alpha3 === void) _mItemAlphaOk = 0;
                var _tl = _gy * _vp + _gx;
                var _tr = _tl + 1;
                var _bl = (_gy + 1) * _vp + _gx;
                var _br = _bl + 1;
                for (var _corner = 0; _corner < 4; _corner++) {
                  var _vid = _tl;
                  var _px = _c.v0x; var _py = _c.v0y;
                  var _ux = _c.uv0x; var _uy = _c.uv0y;
                  var _alpha = _c.alpha0;
                  if (_corner == 1) { _vid = _tr; _px = _c.v1x; _py = _c.v1y; _ux = _c.uv1x; _uy = _c.uv1y; _alpha = _c.alpha1; }
                  else if (_corner == 2) { _vid = _br; _px = _c.v2x; _py = _c.v2y; _ux = _c.uv2x; _uy = _c.uv2y; _alpha = _c.alpha2; }
                  else if (_corner == 3) { _vid = _bl; _px = _c.v3x; _py = _c.v3y; _ux = _c.uv3x; _uy = _c.uv3y; _alpha = _c.alpha3; }
                  if (_vid < 0 || _vid >= _totalVerts) {
                    _mItemPosOk = 0; _mItemUvOk = 0; _mItemAlphaOk = 0; _mItemSharedOk = 0;
                  } else {
                    if (_px === void || _py === void) _mItemPosOk = 0;
                    if (_ux === void || _uy === void) _mItemUvOk = 0;
                    if (_alpha === void) _mItemAlphaOk = 0;
                    if (_mBufSeen[_vid] === void) {
                      _mBufSeen[_vid] = 1;
                      _mSeenCount++;
                      _mBufPosX[_vid] = _px;
                      _mBufPosY[_vid] = _py;
                      _mBufUvX[_vid] = _ux;
                      _mBufUvY[_vid] = _uy;
                      _mBufAlpha[_vid] = _alpha;
                    } else {
                      _mSharedCount++;
                      if (_px === void || _py === void ||
                          Math.abs(_mBufPosX[_vid] - _px) > 0.01 || Math.abs(_mBufPosY[_vid] - _py) > 0.01) {
                        _mItemPosOk = 0; _mItemSharedOk = 0;
                      }
                      if (_ux === void || _uy === void ||
                          Math.abs(_mBufUvX[_vid] - _ux) > 0.001 || Math.abs(_mBufUvY[_vid] - _uy) > 0.001) {
                        _mItemUvOk = 0; _mItemSharedOk = 0;
                      }
                      if (_alpha === void || Math.abs(_mBufAlpha[_vid] - _alpha) > 0.001) {
                        _mItemAlphaOk = 0; _mItemSharedOk = 0;
                      }
                    }
                  }
                }
                if (_tl < 0 || _tl >= _totalVerts || _tr < 0 || _tr >= _totalVerts ||
                    _bl < 0 || _bl >= _totalVerts || _br < 0 || _br >= _totalVerts) _mItemIdxOk = 0;
                if (_mGenIdx == 0) {
                  _mGenFirstCellIndices = "" + _tl + "," + _tr + "," + _bl + "," +
                    _bl + "," + _tr + "," + _br;
                }
                _mGenIdx += 6;
              }
            }
            if (!_mItemPosOk) multiDrawItemPositionOk = 0;
            if (!_mItemUvOk) multiDrawItemUvOk = 0;
            if (!_mItemAlphaOk) multiDrawItemAlphaOk = 0;
            if (!_mItemSharedOk || _mSharedCount <= 0 || _mSeenCount != _totalVerts) multiDrawItemSharedVertexOk = 0;
            if (!_mItemIdxOk || _mGenIdx != _totalIdxs) multiDrawItemIndexOk = 0;
            if (_mGenFirstCellIndices != _pe.consumedFirstCellLocalIndices) multiDrawItemFirstCellIndicesOk = 0;
            if (_div >= 2) {
              var _mc00 = meshCells[_fci];
              var _mc10 = meshCells[_fci + 1];
              var _mc01 = meshCells[_fci + _div];
              var _mc11 = meshCells[_fci + _div + 1];
              if (_mc00 === void || _mc10 === void || _mc01 === void || _mc11 === void) {
                multiDrawItemInteriorOk = 0;
              } else {
                if (Math.abs(_mc00.v2x - _mc10.v3x) > 0.01 || Math.abs(_mc00.v2y - _mc10.v3y) > 0.01 ||
                    Math.abs(_mc00.v2x - _mc01.v1x) > 0.01 || Math.abs(_mc00.v2y - _mc01.v1y) > 0.01 ||
                    Math.abs(_mc00.v2x - _mc11.v0x) > 0.01 || Math.abs(_mc00.v2y - _mc11.v0y) > 0.01 ||
                    Math.abs(_mc10.v0x - _mc00.v1x) > 0.01 || Math.abs(_mc10.v0y - _mc00.v1y) > 0.01 ||
                    Math.abs(_mc01.v0x - _mc00.v3x) > 0.01 || Math.abs(_mc01.v0y - _mc00.v3y) > 0.01) multiDrawItemInteriorOk = 0;
                if (Math.abs(_mc00.uv2x - _mc10.uv3x) > 0.001 || Math.abs(_mc00.uv2y - _mc10.uv3y) > 0.001 ||
                    Math.abs(_mc00.uv2x - _mc01.uv1x) > 0.001 || Math.abs(_mc00.uv2y - _mc01.uv1y) > 0.001 ||
                    Math.abs(_mc00.uv2x - _mc11.uv0x) > 0.001 || Math.abs(_mc00.uv2y - _mc11.uv0y) > 0.001 ||
                    Math.abs(_mc10.uv0x - _mc00.uv1x) > 0.001 || Math.abs(_mc10.uv0y - _mc00.uv1y) > 0.001 ||
                    Math.abs(_mc01.uv0x - _mc00.uv3x) > 0.001 || Math.abs(_mc01.uv0y - _mc00.uv3y) > 0.001) multiDrawItemInteriorOk = 0;
                if (_mc00.alpha2 != _mc10.alpha3 || _mc00.alpha2 != _mc01.alpha1 || _mc00.alpha2 != _mc11.alpha0 ||
                    _mc00.alpha1 != _mc10.alpha0 || _mc00.alpha3 != _mc01.alpha0) multiDrawItemInteriorOk = 0;
              }
            }
            _runVert += _totalVerts;
            _runIdx += _totalIdxs;
            multiDrawItemCount++;
          }
          multiDrawItemTotalVertexCount = _runVert;
          multiDrawItemTotalIndexCount = _runIdx;
          if (frontBefore.rendererPlanVertexCount != _runVert) multiDrawItemSliceMatchOk = 0;
          if (frontBefore.rendererPlanIndexCount != _runIdx) multiDrawItemSliceMatchOk = 0;
        }
      } catch(ignoreMultiBuf) {}
      lines.add(
        "player.rendererFrontState.beforeDraw" +
        "|backend=" + asText(frontBefore.backend) +
        "|stage=" + asText(frontBefore.rendererStage) +
        "|meshPrepared=" + asText(frontBefore.meshPrepared) +
        "|meshDivisionRatio=" + asText(frontBefore.meshDivisionRatio) +
        "|meshDivision=" + asText(frontBefore.meshDivision) +
        "|layoutCount=" + asText(frontBefore.layoutCount) +
        "|drawItemCount=" + asText(frontBefore.drawItemCount) +
        "|frontDrawItemCount=" + asText(frontBefore.frontDrawItemCount) +
        "|frontMeshCellCount=" + asText(frontBefore.frontMeshCellCount) +
        "|frontHitShapeCount=" + asText(frontBefore.frontHitShapeCount) +
        "|frontObjectStateCount=" + asText(frontBefore.frontObjectStateCount) +
        "|frontHitObjectStateCount=" + asText(frontBefore.frontHitObjectStateCount) +
        "|surfaceCount=" + asText(frontBefore.motionRenderMethodSemantics !== void ? frontBefore.motionRenderMethodSemantics.surfaceCount : "void") +
        "|itemWithSurfaceCount=" + asText(frontBefore.motionRenderMethodSemantics !== void ? frontBefore.motionRenderMethodSemantics.itemWithSurfaceCount : "void") +
        "|renderMethodSurfaceCount=" + asText(frontBefore.motionRenderMethodSemantics !== void ? frontBefore.motionRenderMethodSemantics.surfaceCount : "void") +
        "|alphaAwareDrawItemCount=" + asText(frontBefore.alphaAwareDrawItemCount) +
        "|alphaAwareHitShapeCount=" + asText(frontBefore.alphaAwareHitShapeCount) +
        "|estimatedVertexCount=" + asText(frontBefore.estimatedVertexCount) +
        "|estimatedIndexCount=" + asText(frontBefore.estimatedIndexCount) +
        "|prepVertexCount=" + asText(prepBefore !== void ? prepBefore.estimatedVertexCount : "void") +
        "|prepFrontDrawItemCount=" + asText(prepBefore !== void ? prepBefore.frontDrawItemCount : "void") +
        "|prepFrontMeshCellCount=" + asText(prepBefore !== void ? prepBefore.frontMeshCellCount : "void") +
        "|prepFrontHitShapeCount=" + asText(prepBefore !== void ? prepBefore.frontHitShapeCount : "void") +
        "|prepFrontObjectStateCount=" + asText(prepBefore !== void ? prepBefore.frontObjectStateCount : "void") +
        "|prepFrontHitObjectStateCount=" + asText(prepBefore !== void ? prepBefore.frontHitObjectStateCount : "void") +
        "|frontDrawItemsCount=" + asText(frontBefore.frontDrawItems !== void ? frontBefore.frontDrawItems.count : "void") +
        "|frontObjectStatesCount=" + asText(frontBefore.frontObjectStates !== void ? frontBefore.frontObjectStates.count : "void") +
        "|frontMeshCellsCount=" + asText(frontBefore.frontMeshCells !== void ? frontBefore.frontMeshCells.count : "void") +
        "|frontHitShapesCount=" + asText(frontBefore.frontHitShapes !== void ? frontBefore.frontHitShapes.count : "void") +
        "|frontHitObjectStatesCount=" + asText(frontBefore.frontHitObjectStates !== void ? frontBefore.frontHitObjectStates.count : "void") +
        "|firstDrawItem=" + asText(firstDrawItem !== void ? firstDrawItem.name : "void") +
        "|firstDrawItemAlpha=" + asText(firstDrawItem !== void ? firstDrawItem.alphaMax : "void") +
        "|firstDrawItemObject=" + asText(firstDrawItem !== void ? firstDrawItem.hitObjectName : "void") +
        "|firstDrawItemObjectPath=" + asText(firstDrawItem !== void ? firstDrawItem.hitObjectPath : "void") +
        "|firstDrawItemState=" + asText(firstDrawItem !== void ? firstDrawItem.hitStateName : "void") +
        "|firstDrawItemStateClass=" + asText(firstDrawItem !== void ? firstDrawItem.hitStateClass : "void") +
        "|firstDrawItemStateGroup=" + asText(firstDrawItem !== void ? firstDrawItem.hitStateGroup : "void") +
        "|firstDrawItemStatePath=" + asText(firstDrawItem !== void ? firstDrawItem.hitStatePath : "void") +
        "|firstDrawItemPart=" + asText(firstDrawItem !== void ? firstDrawItem.hitPartName : "void") +
        "|firstDrawItemRole=" + asText(firstDrawItem !== void ? firstDrawItem.hitRole : "void") +
        "|firstDrawItemProxy=" + asText(firstDrawItem !== void ? firstDrawItem.layoutProxy : "void") +
        "|firstDrawItemSourceIndex=" + asText(firstDrawItem !== void ? firstDrawItem.sourceIndex : "void") +
        "|firstDrawItemPriority=" + asText(firstDrawItem !== void ? firstDrawItem.hitPriority : "void") +
        "|firstDrawItemQuadCount=" + asText(firstDrawItem !== void ? firstDrawItem.quadCount : "void") +
        "|firstDrawItemVertexCount=" + asText(firstDrawItem !== void ? firstDrawItem.vertexCount : "void") +
        "|firstDrawItemIndexCount=" + asText(firstDrawItem !== void ? firstDrawItem.indexCount : "void") +
        "|firstDrawItemMeshDivision=" + asText(firstDrawItem !== void ? firstDrawItem.meshDivision : "void") +
        "|firstDrawItemV0x=" + asText(firstDrawItem !== void ? firstDrawItem.v0x : "void") +
        "|firstDrawItemV0y=" + asText(firstDrawItem !== void ? firstDrawItem.v0y : "void") +
        "|firstObjectState=" + asText(firstObjectState !== void ? firstObjectState.name : "void") +
        "|firstObjectStateObjectPath=" + asText(firstObjectState !== void ? firstObjectState.hitObjectPath : "void") +
        "|firstObjectStateStateGroup=" + asText(firstObjectState !== void ? firstObjectState.hitStateGroup : "void") +
        "|firstObjectStateSourceCount=" + asText(firstObjectState !== void ? firstObjectState.sourceCount : "void") +
        "|firstObjectStateDrawCount=" + asText(firstObjectState !== void ? firstObjectState.drawItemCount : "void") +
        "|semanticDrawItem=" + asText(semanticItem !== void ? semanticItem.name : "void") +
        "|semanticDrawItemObject=" + asText(semanticItem !== void ? semanticItem.hitObjectName : "void") +
        "|semanticDrawItemStateClass=" + asText(semanticItem !== void ? semanticItem.hitStateClass : "void") +
        "|semanticDrawItemPart=" + asText(semanticItem !== void ? semanticItem.hitPartName : "void") +
        "|semanticDrawItemRole=" + asText(semanticItem !== void ? semanticItem.hitRole : "void") +
        "|semanticDrawItemInteractive=" + asText(semanticItem !== void ? semanticItem.hitInteractive : "void") +
        "|firstMeshCell=" + asText(firstMeshCell !== void ? firstMeshCell.name : "void") +
        "|firstMeshCellObject=" + asText(firstMeshCell !== void ? firstMeshCell.hitObjectName : "void") +
        "|firstMeshCellStateClass=" + asText(firstMeshCell !== void ? firstMeshCell.hitStateClass : "void") +
        "|firstMeshCellPart=" + asText(firstMeshCell !== void ? firstMeshCell.hitPartName : "void") +
        "|firstMeshCellRole=" + asText(firstMeshCell !== void ? firstMeshCell.hitRole : "void") +
        "|firstHitShapeType=" + asText(firstHitShape !== void ? firstHitShape.type : "void") +
        "|firstHitShapeObject=" + asText(firstHitShape !== void ? firstHitShape.hitObjectName : "void") +
        "|firstHitShapeObjectPath=" + asText(firstHitShape !== void ? firstHitShape.hitObjectPath : "void") +
        "|firstHitShapeState=" + asText(firstHitShape !== void ? firstHitShape.hitStateName : "void") +
        "|firstHitShapeStateClass=" + asText(firstHitShape !== void ? firstHitShape.hitStateClass : "void") +
        "|firstHitShapeStateGroup=" + asText(firstHitShape !== void ? firstHitShape.hitStateGroup : "void") +
        "|firstHitShapeStatePath=" + asText(firstHitShape !== void ? firstHitShape.hitStatePath : "void") +
        "|firstHitShapePart=" + asText(firstHitShape !== void ? firstHitShape.hitPartName : "void") +
        "|firstHitShapeRole=" + asText(firstHitShape !== void ? firstHitShape.hitRole : "void") +
        "|firstHitShapeProxy=" + asText(firstHitShape !== void ? firstHitShape.layoutProxy : "void") +
        "|firstHitShapeSourceIndex=" + asText(firstHitShape !== void ? firstHitShape.sourceIndex : "void") +
        "|firstHitShapePriority=" + asText(firstHitShape !== void ? firstHitShape.hitPriority : "void") +
        "|firstHitObjectState=" + asText(firstHitObjectState !== void ? firstHitObjectState.name : "void") +
        "|firstHitObjectStateObjectPath=" + asText(firstHitObjectState !== void ? firstHitObjectState.hitObjectPath : "void") +
        "|firstHitObjectStateStateGroup=" + asText(firstHitObjectState !== void ? firstHitObjectState.hitStateGroup : "void") +
        "|firstHitObjectStateSourceCount=" + asText(firstHitObjectState !== void ? firstHitObjectState.sourceCount : "void") +
        "|firstHitObjectStateShapeCount=" + asText(firstHitObjectState !== void ? firstHitObjectState.hitShapeCount : "void") +
        "|semanticHitShape=" + asText(semanticShape !== void ? semanticShape.name : "void") +
        "|semanticHitShapeObject=" + asText(semanticShape !== void ? semanticShape.hitObjectName : "void") +
        "|semanticHitShapeStateClass=" + asText(semanticShape !== void ? semanticShape.hitStateClass : "void") +
        "|semanticHitShapePart=" + asText(semanticShape !== void ? semanticShape.hitPartName : "void") +
        "|semanticHitShapeRole=" + asText(semanticShape !== void ? semanticShape.hitRole : "void") +
        "|semanticHitShapeInteractive=" + asText(semanticShape !== void ? semanticShape.hitInteractive : "void") +
        "|firstMeshCellV0x=" + asText(firstMeshCell !== void ? firstMeshCell.v0x : "void") +
        "|firstMeshCellV0y=" + asText(firstMeshCell !== void ? firstMeshCell.v0y : "void") +
        "|firstMeshCellUv0x=" + asText(firstMeshCell !== void ? firstMeshCell.uv0x : "void") +
        "|firstMeshCellUv0y=" + asText(firstMeshCell !== void ? firstMeshCell.uv0y : "void") +
        "|firstMeshCellUv2x=" + asText(firstMeshCell !== void ? firstMeshCell.uv2x : "void") +
        "|firstMeshCellUv2y=" + asText(firstMeshCell !== void ? firstMeshCell.uv2y : "void") +
        "|firstMeshCellUv1x=" + asText(firstMeshCell !== void ? firstMeshCell.uv1x : "void") +
        "|firstMeshCellUv1y=" + asText(firstMeshCell !== void ? firstMeshCell.uv1y : "void") +
        "|secondMeshCellUv0x=" + asText(scUv0x) +
        "|secondMeshCellUv0y=" + asText(scUv0y) +
        "|secondMeshCellGridX=" + asText(scGridX) +
        "|secondMeshCellGridY=" + asText(scGridY) +
        "|firstMeshCellAlphaAllEqual=" + asText(firstMeshCellAlphaEqual) +
        "|firstMeshCellAlphaVal=" + asText(firstMeshCellAlphaVal) +
        "|firstDrawItemFirstCellIndex=" + asText(firstDrawItem !== void ? firstDrawItem.firstCellIndex : "void") +
        "|firstDrawItemCellCount=" + asText(firstDrawItem !== void ? firstDrawItem.cellCount : "void") +
        "|firstHitShapeAlphaThreshold=" + asText(firstHitShape !== void ? firstHitShape.alphaThreshold : "void") +
        "|drawOrderCount=" + asText(frontBefore.drawOrder !== void ? frontBefore.drawOrder.count : "void") +
        "|drawOrderFirst=" + asText(frontBefore.drawOrder !== void && frontBefore.drawOrder.count > 0 ? frontBefore.drawOrder[0] : "void") +
        "|firstHitShapeVertexCount=" + asText(firstHitShape !== void ? firstHitShape.vertexCount : "void") +
        "|firstHitShapeV0x=" + asText(firstHitShape !== void ? firstHitShape.v0x : "void") +
        "|firstHitShapeV0y=" + asText(firstHitShape !== void ? firstHitShape.v0y : "void") +
        "|bustScale=" + asText(frontBefore.bustScale) +
        "|hairScale=" + asText(frontBefore.hairScale) +
        "|partsScale=" + asText(frontBefore.partsScale) +
        "|completionType=" + asText(frontBefore.completionType) +
        "|firstDrawItemGridContinuityOk=" + asText(firstDrawItemGridContinuityOk) +
        "|firstDrawItemGridVertexContiguityOk=" + asText(firstDrawItemGridVertexContiguityOk) +
        "|firstDrawItemAllCellsSameItem=" + asText(firstDrawItemAllCellsSameItem) +
        "|crossItemIndexContiguityOk=" + asText(crossItemIndexContiguityOk) +
        "|crossItemMeshCountMatches=" + asText(crossItemMeshCountMatches) +
        "|crossItemNoGap=" + asText(crossItemNoGap) +
        "|crossItemNoOverlap=" + asText(crossItemNoOverlap) +
        "|crossItemTotalDrawItems=" + asText(crossItemTotalDrawItems) +
        "|crossItemTotalCells=" + asText(crossItemTotalCells) +
        "|consumerDrawOrderValid=" + asText(consumerDrawOrderValid) +
        "|consumerAllDrawItemsReachable=" + asText(consumerAllDrawItemsReachable) +
        "|consumerCellCoverageOk=" + asText(consumerCellCoverageOk) +
        "|consumerTotalVertexCount=" + asText(consumerTotalVertexCount) +
        "|consumerTotalIndexCount=" + asText(consumerTotalIndexCount) +
        "|planExists=" + asText(planExists) +
        "|planEntryCountMatches=" + asText(planEntryCountMatches) +
        "|planVertexOffsetsContiguous=" + asText(planVertexOffsetsContiguous) +
        "|planIndexOffsetsContiguous=" + asText(planIndexOffsetsContiguous) +
        "|planMatchesDrawOrder=" + asText(planMatchesDrawOrder) +
        "|planVertexTotalMatches=" + asText(planVertexTotalMatches) +
        "|planIndexTotalMatches=" + asText(planIndexTotalMatches) +
        "|planDrawPassCountMatches=" + asText(planDrawPassCountMatches) +
        "|rendererPlanVertexCount=" + asText(frontBefore.rendererPlanVertexCount) +
        "|rendererPlanIndexCount=" + asText(frontBefore.rendererPlanIndexCount) +
        "|rendererPlanDrawPassCount=" + asText(frontBefore.rendererPlanDrawPassCount) +
        "|consumedFirstCellIndicesValid=" + asText(consumedFirstCellIndicesValid) +
        "|consumedVertexRangeExpressible=" + asText(consumedVertexRangeExpressible) +
        "|consumedIndexRangeExpressible=" + asText(consumedIndexRangeExpressible) +
        "|consumedIndexCountMathOk=" + asText(consumedIndexCountMathOk) +
        "|consumedVertexCountMathOk=" + asText(consumedVertexCountMathOk) +
        "|firstDrawItemBufferPositionOk=" + asText(firstDrawItemBufferPositionOk) +
        "|firstDrawItemBufferUvOk=" + asText(firstDrawItemBufferUvOk) +
        "|firstDrawItemBufferAlphaOk=" + asText(firstDrawItemBufferAlphaOk) +
        "|firstDrawItemBufferIndexOk=" + asText(firstDrawItemBufferIndexOk) +
        "|firstDrawItemBufferSharedVertexOk=" + asText(firstDrawItemBufferSharedVertexOk) +
        "|firstDrawItemBufferVertexCountMatch=" + asText(firstDrawItemBufferVertexCountMatch) +
        "|firstDrawItemBufferIndexCountMatch=" + asText(firstDrawItemBufferIndexCountMatch) +
        "|firstDrawItemBufferVertexCount=" + asText(firstDrawItemBufferVertexCount) +
        "|firstDrawItemBufferIndexCount=" + asText(firstDrawItemBufferIndexCount) +
        "|firstDrawItemBufferInteriorPositionOk=" + asText(firstDrawItemBufferInteriorPositionOk) +
        "|firstDrawItemBufferInteriorUvOk=" + asText(firstDrawItemBufferInteriorUvOk) +
        "|firstDrawItemBufferInteriorAlphaOk=" + asText(firstDrawItemBufferInteriorAlphaOk) +
        "|firstDrawItemBufferAllCellsPositionOk=" + asText(firstDrawItemBufferAllCellsPositionOk) +
        "|firstDrawItemBufferAllCellsUvOk=" + asText(firstDrawItemBufferAllCellsUvOk) +
        "|multiDrawItemCount=" + asText(multiDrawItemCount) +
        "|multiDrawItemVertexCountMatch=" + asText(multiDrawItemVertexCountMatch) +
        "|multiDrawItemIndexCountMatch=" + asText(multiDrawItemIndexCountMatch) +
        "|multiDrawItemPositionOk=" + asText(multiDrawItemPositionOk) +
        "|multiDrawItemUvOk=" + asText(multiDrawItemUvOk) +
        "|multiDrawItemAlphaOk=" + asText(multiDrawItemAlphaOk) +
        "|multiDrawItemIndexOk=" + asText(multiDrawItemIndexOk) +
        "|multiDrawItemSharedVertexOk=" + asText(multiDrawItemSharedVertexOk) +
        "|multiDrawItemInteriorOk=" + asText(multiDrawItemInteriorOk) +
        "|multiDrawItemFirstCellIndicesOk=" + asText(multiDrawItemFirstCellIndicesOk) +
        "|multiDrawItemOffsetContiguousOk=" + asText(multiDrawItemOffsetContiguousOk) +
        "|multiDrawItemSliceMatchOk=" + asText(multiDrawItemSliceMatchOk) +
        "|multiDrawItemTotalVertexCount=" + asText(multiDrawItemTotalVertexCount) +
        "|multiDrawItemTotalIndexCount=" + asText(multiDrawItemTotalIndexCount)
      );

      var baseLayer = Window.mainWindow.primaryLayer;
      var drawLayer = new Layer(Window.mainWindow, baseLayer);
      drawLayer.setPos(0, 0);
      drawLayer.setSize(1280, 720);
      drawLayer.visible = true;
      pRenderer.draw(drawLayer);
      var frontAfterFirst = pRenderer.getRendererFrontState();
      lines.add(
        "player.rendererFrontState.afterFirstDraw" +
        "|hadTarget=" + asText(frontAfterFirst.lastDrawHadTarget) +
        "|loadedLayerImage=" + asText(frontAfterFirst.lastDrawLoadedLayerImage) +
        "|fallback=" + asText(frontAfterFirst.lastDrawUsedFallback) +
        "|cacheHit=" + asText(frontAfterFirst.lastDrawCacheHit) +
        "|result=" + asText(frontAfterFirst.lastDrawResult) +
        "|lastPath=" + asText(frontAfterFirst.lastDrawPath) +
        "|lastFrame=" + asText(frontAfterFirst.lastDrawFrame) +
        "|invocations=" + asText(frontAfterFirst.drawInvocationCount) +
        "|actualDraws=" + asText(frontAfterFirst.drawActualCount) +
        "|meshDivisionRatio=" + asText(frontAfterFirst.meshDivisionRatio) +
        "|estimatedIndexCount=" + asText(frontAfterFirst.estimatedIndexCount) +
        "|drawTimeConsumptionValid=" + asText(frontAfterFirst.drawTimeConsumptionValid) +
        "|drawTimeConsumedDrawItemCount=" + asText(frontAfterFirst.drawTimeConsumedDrawItemCount) +
        "|drawTimeConsumedVertexCount=" + asText(frontAfterFirst.drawTimeConsumedVertexCount) +
        "|drawTimeConsumedIndexCount=" + asText(frontAfterFirst.drawTimeConsumedIndexCount) +
        "|drawTimeConsumedCellCount=" + asText(frontAfterFirst.drawTimeConsumedCellCount) +
        "|drawTimePlanSourceCount=" + asText(frontAfterFirst.drawTimePlanSourceCount) +
        "|drawTimeRendererPlanCount=" + asText(frontAfterFirst.drawTimeRendererPlanCount) +
        "|drawTimePlanVertexCount=" + asText(frontAfterFirst.drawTimePlanVertexCount) +
        "|drawTimePlanIndexCount=" + asText(frontAfterFirst.drawTimePlanIndexCount) +
        "|drawTimePlanCellCount=" + asText(frontAfterFirst.drawTimePlanCellCount) +
        "|drawTimePlanDrawPassCount=" + asText(frontAfterFirst.drawTimePlanDrawPassCount) +
        "|drawTimePlanHash=" + asText(frontAfterFirst.drawTimePlanHash) +
        "|drawTimeRendererPlanHash=" + asText(frontAfterFirst.drawTimeRendererPlanHash) +
        "|drawTimeRuntimeSourceCount=" + asText(frontAfterFirst.drawTimeRuntimeSourceCount) +
        "|drawTimeRuntimeVertexCount=" + asText(frontAfterFirst.drawTimeRuntimeVertexCount) +
        "|drawTimeRuntimeIndexCount=" + asText(frontAfterFirst.drawTimeRuntimeIndexCount) +
        "|drawTimeRuntimeCellCount=" + asText(frontAfterFirst.drawTimeRuntimeCellCount) +
        "|drawTimeRuntimeDrawPassCount=" + asText(frontAfterFirst.drawTimeRuntimeDrawPassCount) +
        "|drawTimeRuntimeHash=" + asText(frontAfterFirst.drawTimeRuntimeHash) +
        "|drawTimeRuntimeContractOk=" + asText(frontAfterFirst.drawTimeRuntimeContractOk) +
        "|drawRuntimeResourceBuilt=" + asText(frontAfterFirst.drawRuntimeResourceBuilt) +
        "|drawRuntimeSource=" + asText(frontAfterFirst.drawRuntimeSource) +
        "|drawRuntimeLayoutCount=" + asText(frontAfterFirst.drawRuntimeLayoutCount) +
        "|drawRuntimeFrontDrawItemCount=" + asText(frontAfterFirst.drawRuntimeFrontDrawItemCount) +
        "|drawRuntimeFrontHitShapeCount=" + asText(frontAfterFirst.drawRuntimeFrontHitShapeCount) +
        "|drawRuntimeRenderMethodItemCount=" + asText(frontAfterFirst.drawRuntimeRenderMethodItemCount) +
        "|drawRuntimeObject=" + asText(frontAfterFirst.drawRuntimeObject) +
        "|drawRuntimeMotion=" + asText(frontAfterFirst.drawRuntimeMotion) +
        "|drawRuntimeTick=" + asText(frontAfterFirst.drawRuntimeTick) +
        "|drawTimeVertexCountMatchesPlan=" + asText(frontAfterFirst.drawTimeVertexCountMatchesPlan) +
        "|drawTimeIndexCountMatchesPlan=" + asText(frontAfterFirst.drawTimeIndexCountMatchesPlan) +
        "|drawTimeCellCountMatchesPlan=" + asText(frontAfterFirst.drawTimeCellCountMatchesPlan) +
        "|drawTimeDrawPassMatchesPlan=" + asText(frontAfterFirst.drawTimeDrawPassMatchesPlan) +
        "|drawTimeOffsetContiguousOk=" + asText(frontAfterFirst.drawTimeOffsetContiguousOk) +
        "|drawTimePerItemCountOk=" + asText(frontAfterFirst.drawTimePerItemCountOk) +
        "|drawTimePerItemOrderOk=" + asText(frontAfterFirst.drawTimePerItemOrderOk) +
        "|drawTimePerItemSliceOk=" + asText(frontAfterFirst.drawTimePerItemSliceOk) +
        "|drawTimeContractMatchesPlan=" + asText(frontAfterFirst.drawTimeContractMatchesPlan) +
        "|drawTimeFirstRuntimeItemOk=" + asText(frontAfterFirst.drawTimeFirstRuntimeItemOk) +
        "|drawTimeLastRuntimeItemOk=" + asText(frontAfterFirst.drawTimeLastRuntimeItemOk) +
        "|drawTimeFirstItemPlanOk=" + asText(frontAfterFirst.drawTimeFirstItemPlanOk) +
        "|drawTimeLastItemPlanOk=" + asText(frontAfterFirst.drawTimeLastItemPlanOk) +
        "|drawTimeFirstItemHash=" + asText(frontAfterFirst.drawTimeFirstItemHash) +
        "|drawTimeLastItemHash=" + asText(frontAfterFirst.drawTimeLastItemHash) +
        "|drawTimeFirstItemVertexOffset=" + asText(frontAfterFirst.drawTimeFirstItemVertexOffset) +
        "|drawTimeLastItemVertexOffset=" + asText(frontAfterFirst.drawTimeLastItemVertexOffset) +
        "|drawTimeFirstItemVertexCount=" + asText(frontAfterFirst.drawTimeFirstItemVertexCount) +
        "|drawTimeLastItemVertexCount=" + asText(frontAfterFirst.drawTimeLastItemVertexCount) +
        "|drawTimeFirstItemCellCount=" + asText(frontAfterFirst.drawTimeFirstItemCellCount) +
        "|drawTimeLastItemCellCount=" + asText(frontAfterFirst.drawTimeLastItemCellCount) +
        "|commandBufferBuilt=" + asText(frontAfterFirst.commandBufferBuilt) +
        "|commandBufferCount=" + asText(frontAfterFirst.commandBufferCount) +
        "|commandBufferHash=" + asText(frontAfterFirst.commandBufferHash) +
        "|commandBufferMatchesRendererPlan=" + asText(frontAfterFirst.commandBufferMatchesRendererPlan) +
        "|commandBufferRuntimeContractOk=" + asText(frontAfterFirst.commandBufferRuntimeContractOk) +
        "|commandBufferOffsetsContiguous=" + asText(frontAfterFirst.commandBufferOffsetsContiguous) +
        "|commandBufferPerEntryOk=" + asText(frontAfterFirst.commandBufferPerEntryOk) +
        "|commandBufferFirstDrawItemIndex=" + asText(frontAfterFirst.commandBufferFirstDrawItemIndex) +
        "|commandBufferFirstSourceIndex=" + asText(frontAfterFirst.commandBufferFirstSourceIndex) +
        "|commandBufferFirstVertexOffset=" + asText(frontAfterFirst.commandBufferFirstVertexOffset) +
        "|commandBufferFirstIndexOffset=" + asText(frontAfterFirst.commandBufferFirstIndexOffset) +
        "|commandBufferFirstFirstCellIndex=" + asText(frontAfterFirst.commandBufferFirstFirstCellIndex) +
        "|commandBufferFirstVertexCount=" + asText(frontAfterFirst.commandBufferFirstVertexCount) +
        "|commandBufferFirstIndexCount=" + asText(frontAfterFirst.commandBufferFirstIndexCount) +
        "|commandBufferFirstCellCount=" + asText(frontAfterFirst.commandBufferFirstCellCount) +
        "|commandBufferLastDrawItemIndex=" + asText(frontAfterFirst.commandBufferLastDrawItemIndex) +
        "|commandBufferLastSourceIndex=" + asText(frontAfterFirst.commandBufferLastSourceIndex) +
        "|commandBufferLastVertexOffset=" + asText(frontAfterFirst.commandBufferLastVertexOffset) +
        "|commandBufferLastIndexOffset=" + asText(frontAfterFirst.commandBufferLastIndexOffset) +
        "|commandBufferLastFirstCellIndex=" + asText(frontAfterFirst.commandBufferLastFirstCellIndex) +
        "|commandBufferLastVertexCount=" + asText(frontAfterFirst.commandBufferLastVertexCount) +
        "|commandBufferLastIndexCount=" + asText(frontAfterFirst.commandBufferLastIndexCount) +
        "|commandBufferLastCellCount=" + asText(frontAfterFirst.commandBufferLastCellCount) +
        "|rendererCommandBuilt=" + asText(frontAfterFirst.rendererCommandBuilt) +
        "|rendererCommandCount=" + asText(frontAfterFirst.rendererCommandCount) +
        "|rendererCommandHash=" + asText(frontAfterFirst.rendererCommandHash) +
        "|rendererCommandVertexTotal=" + asText(frontAfterFirst.rendererCommandVertexTotal) +
        "|rendererCommandIndexTotal=" + asText(frontAfterFirst.rendererCommandIndexTotal) +
        "|rendererCommandCellTotal=" + asText(frontAfterFirst.rendererCommandCellTotal) +
        "|rendererCommandMatchesRendererPlan=" + asText(frontAfterFirst.rendererCommandMatchesRendererPlan) +
        "|rendererCommandRuntimeContractOk=" + asText(frontAfterFirst.rendererCommandRuntimeContractOk) +
        "|rendererCommandMismatchIndex=" + asText(frontAfterFirst.rendererCommandMismatchIndex) +
        "|rendererCommandMismatchDetails=" + asText(frontAfterFirst.rendererCommandMismatchDetails) +
        "|rendererCommandMismatchKind=" + asText(frontAfterFirst.rendererCommandMismatchKind) +
        "|rendererCommandFirstMismatchField=" + asText(frontAfterFirst.rendererCommandFirstMismatchField) +
        "|rendererCommandPlanCompared=" + asText(frontAfterFirst.rendererCommandPlanCompared) +
        "|rendererCommandPlanCount=" + asText(frontAfterFirst.rendererCommandPlanCount) +
        "|rendererCommandEntryComparedCount=" + asText(frontAfterFirst.rendererCommandEntryComparedCount) +
        "|rendererCommandEntryMatchCount=" + asText(frontAfterFirst.rendererCommandEntryMatchCount) +
        "|rendererCommandPlanHash=" + asText(frontAfterFirst.rendererCommandPlanHash) +
        "|rendererCommandSharedHash=" + asText(frontAfterFirst.rendererCommandSharedHash) +
        "|rendererConsumerRan=" + asText(frontAfterFirst.rendererConsumerRan) +
        "|rendererConsumerMatchesProducer=" + asText(frontAfterFirst.rendererConsumerMatchesProducer)
      );
      lines.add(
        "player.rendererFrontState.rendererCommandSample" +
        "|cmdCount=" + asText(frontAfterFirst.rendererCommandCount) +
        "|planCount=" + asText(frontAfterFirst.rendererCommandPlanCount) +
        "|compared=" + asText(frontAfterFirst.rendererCommandPlanCompared) +
        "|comparedCount=" + asText(frontAfterFirst.rendererCommandEntryComparedCount) +
        "|entriesMatchCount=" + asText(frontAfterFirst.rendererCommandEntryMatchCount) +
        "|firstMismatch=" + asText(frontAfterFirst.rendererCommandMismatchIndex) +
        "|firstMismatchField=" + asText(frontAfterFirst.rendererCommandFirstMismatchField) +
        "|firstMismatchDetail=" + asText(frontAfterFirst.rendererCommandMismatchDetails) +
        "|planHash=" + asText(frontAfterFirst.rendererCommandPlanHash) +
        "|sharedHash=" + asText(frontAfterFirst.rendererCommandSharedHash)
      );
      lines.add(
        "player.rendererFrontState.rendererConsumer" +
        "|ran=" + asText(frontAfterFirst.rendererConsumerRan) +
        "|built=" + asText(frontAfterFirst.rendererConsumerBuilt) +
        "|source=" + asText(frontAfterFirst.rendererConsumerSource) +
        "|commandCount=" + asText(frontAfterFirst.rendererConsumerCommandCount) +
        "|vertexTotal=" + asText(frontAfterFirst.rendererConsumerVertexTotal) +
        "|indexTotal=" + asText(frontAfterFirst.rendererConsumerIndexTotal) +
        "|cellTotal=" + asText(frontAfterFirst.rendererConsumerCellTotal) +
        "|offsetsContiguous=" + asText(frontAfterFirst.rendererConsumerOffsetsContiguous) +
        "|perEntryOk=" + asText(frontAfterFirst.rendererConsumerPerEntryOk) +
        "|orderOk=" + asText(frontAfterFirst.rendererConsumerOrderOk) +
        "|sliceOk=" + asText(frontAfterFirst.rendererConsumerSliceOk) +
        "|firstCommandHash=" + asText(frontAfterFirst.rendererConsumerFirstCommandHash) +
        "|lastCommandHash=" + asText(frontAfterFirst.rendererConsumerLastCommandHash) +
        "|commandHash=" + asText(frontAfterFirst.rendererConsumerCommandHash) +
        "|matchesProducer=" + asText(frontAfterFirst.rendererConsumerMatchesProducer) +
        "|mismatchKind=" + asText(frontAfterFirst.rendererConsumerMismatchKind) +
        "|mismatchIndex=" + asText(frontAfterFirst.rendererConsumerMismatchIndex) +
        "|mismatchDetails=" + asText(frontAfterFirst.rendererConsumerMismatchDetails) +
        "|hashMatchesCommand=" + asText(frontAfterFirst.rendererConsumerHashMatchesCommand) +
        "|consumedIR=" + asText(frontAfterFirst.rendererConsumerConsumedIR) +
        "|commandSource=" + asText(frontAfterFirst.rendererConsumerCommandSource)
      );
      lines.add(
        "player.rendererFrontState.rendererUploadPrep" +
        "|prepared=" + asText(frontAfterFirst.rendererUploadPrepared) +
        "|ran=" + asText(frontAfterFirst.rendererUploadRan) +
        "|source=" + asText(frontAfterFirst.rendererUploadSource) +
        "|commandCount=" + asText(frontAfterFirst.rendererUploadCommandCount) +
        "|vertexBufferCount=" + asText(frontAfterFirst.rendererUploadVertexBufferCount) +
        "|indexBufferCount=" + asText(frontAfterFirst.rendererUploadIndexBufferCount) +
        "|cellCount=" + asText(frontAfterFirst.rendererUploadCellCount) +
        "|vertexWriteCount=" + asText(frontAfterFirst.rendererUploadVertexWriteCount) +
        "|indexWriteCount=" + asText(frontAfterFirst.rendererUploadIndexWriteCount) +
        "|alphaWriteCount=" + asText(frontAfterFirst.rendererUploadAlphaWriteCount) +
        "|uvWriteCount=" + asText(frontAfterFirst.rendererUploadUvWriteCount) +
        "|offsetsOk=" + asText(frontAfterFirst.rendererUploadOffsetsOk) +
        "|rangesOk=" + asText(frontAfterFirst.rendererUploadRangesOk) +
        "|perCommandOk=" + asText(frontAfterFirst.rendererUploadPerCommandOk) +
        "|vertexHash=" + asText(frontAfterFirst.rendererUploadVertexHash) +
        "|indexHash=" + asText(frontAfterFirst.rendererUploadIndexHash) +
        "|alphaHash=" + asText(frontAfterFirst.rendererUploadAlphaHash) +
        "|uvHash=" + asText(frontAfterFirst.rendererUploadUvHash) +
        "|firstVertexSample=" + asText(frontAfterFirst.rendererUploadFirstVertexSample) +
        "|lastVertexSample=" + asText(frontAfterFirst.rendererUploadLastVertexSample) +
        "|firstIndexSample=" + asText(frontAfterFirst.rendererUploadFirstIndexSample) +
        "|lastIndexSample=" + asText(frontAfterFirst.rendererUploadLastIndexSample) +
        "|mismatchKind=" + asText(frontAfterFirst.rendererUploadMismatchKind) +
        "|mismatchIndex=" + asText(frontAfterFirst.rendererUploadMismatchIndex) +
        "|mismatchDetails=" + asText(frontAfterFirst.rendererUploadMismatchDetails) +
        "|stagingArtifactPopulated=" + asText(frontAfterFirst.rendererUploadStagingArtifactPopulated) +
        "|stagingVertexArrayHash=" + asText(frontAfterFirst.rendererUploadStagingVertexArrayHash) +
        "|stagingIndexArrayHash=" + asText(frontAfterFirst.rendererUploadStagingIndexArrayHash) +
        "|stagingAlphaArrayHash=" + asText(frontAfterFirst.rendererUploadStagingAlphaArrayHash) +
        "|stagingUvArrayHash=" + asText(frontAfterFirst.rendererUploadStagingUvArrayHash) +
        "|stagingFirstPosSample=" + asText(frontAfterFirst.rendererUploadStagingFirstPositionSample) +
        "|stagingLastPosSample=" + asText(frontAfterFirst.rendererUploadStagingLastPositionSample) +
        "|stagingFirstUvSample=" + asText(frontAfterFirst.rendererUploadStagingFirstUvSample) +
        "|stagingLastUvSample=" + asText(frontAfterFirst.rendererUploadStagingLastUvSample) +
        "|stagingFirstAlphaSample=" + asText(frontAfterFirst.rendererUploadStagingFirstAlphaSample) +
        "|stagingLastAlphaSample=" + asText(frontAfterFirst.rendererUploadStagingLastAlphaSample) +
        "|stagingIndexRangeMin=" + asText(frontAfterFirst.rendererUploadStagingIndexRangeMin) +
        "|stagingIndexRangeMax=" + asText(frontAfterFirst.rendererUploadStagingIndexRangeMax) +
        "|m4SurfaceChainCommandCount=" + asText(frontAfterFirst.rendererUploadM4SurfaceChainCommandCount) +
        "|m4MaxSurfaceChainLength=" + asText(frontAfterFirst.rendererUploadM4MaxSurfaceChainLength) +
        "|m4RemappedVertexCount=" + asText(frontAfterFirst.rendererUploadM4RemappedVertexCount) +
        "|m4ViewportTransformedVertexCount=" + asText(frontAfterFirst.rendererUploadM4ViewportTransformedVertexCount) +
        "|m4SampleNdcX=" + asText(frontAfterFirst.rendererUploadM4SampleNdcX) +
        "|m4SampleNdcY=" + asText(frontAfterFirst.rendererUploadM4SampleNdcY) +
        "|m4SamplePixelX=" + asText(frontAfterFirst.rendererUploadM4SamplePixelX) +
        "|m4SamplePixelY=" + asText(frontAfterFirst.rendererUploadM4SamplePixelY) +
        "|m4SampleMaxAbsDelta=" + asText(frontAfterFirst.rendererUploadM4SampleMaxAbsError)
      );
      lines.add(
        "player.rendererFrontState.rendererShadowDraw" +
        "|ran=" + asText(frontAfterFirst.rendererShadowDrawRan) +
        "|consumed=" + asText(frontAfterFirst.rendererShadowDrawConsumed) +
        "|source=" + asText(frontAfterFirst.rendererShadowDrawSource) +
        "|consumedCommandCount=" + asText(frontAfterFirst.rendererShadowDrawCommandCount) +
        "|consumedVertexCount=" + asText(frontAfterFirst.rendererShadowDrawVertexCount) +
        "|consumedIndexCount=" + asText(frontAfterFirst.rendererShadowDrawIndexCount) +
        "|consumedCellCount=" + asText(frontAfterFirst.rendererShadowDrawCellCount) +
        "|indexInRange=" + asText(frontAfterFirst.rendererShadowDrawIndexInRange) +
        "|indexRangeMin=" + asText(frontAfterFirst.rendererShadowDrawIndexRangeMin) +
        "|indexRangeMax=" + asText(frontAfterFirst.rendererShadowDrawIndexRangeMax) +
        "|coverageMinX=" + asText(frontAfterFirst.rendererShadowDrawCoverageMinX) +
        "|coverageMinY=" + asText(frontAfterFirst.rendererShadowDrawCoverageMinY) +
        "|coverageMaxX=" + asText(frontAfterFirst.rendererShadowDrawCoverageMaxX) +
        "|coverageMaxY=" + asText(frontAfterFirst.rendererShadowDrawCoverageMaxY) +
        "|coveredTriangleCount=" + asText(frontAfterFirst.rendererShadowDrawCoveredTriangleCount) +
        "|coveredCellCount=" + asText(frontAfterFirst.rendererShadowDrawCoveredCellCount) +
        "|nonZeroAlphaVertices=" + asText(frontAfterFirst.rendererShadowDrawNonZeroAlphaVertices) +
        "|consumedPosHash=" + asText(frontAfterFirst.rendererShadowDrawConsumedPosHash) +
        "|consumedUvHash=" + asText(frontAfterFirst.rendererShadowDrawConsumedUvHash) +
        "|consumedAlphaHash=" + asText(frontAfterFirst.rendererShadowDrawConsumedAlphaHash) +
        "|consumedIndexHash=" + asText(frontAfterFirst.rendererShadowDrawConsumedIndexHash) +
        "|consumedCompositeHash=" + asText(frontAfterFirst.rendererShadowDrawConsumedCompositeHash) +
        "|firstConsumedTriangle=" + asText(frontAfterFirst.rendererShadowDrawFirstConsumedTriangle) +
        "|firstConsumedPixelSample=" + asText(frontAfterFirst.rendererShadowDrawFirstConsumedPixelSample) +
        "|lastConsumedTriangle=" + asText(frontAfterFirst.rendererShadowDrawLastConsumedTriangle) +
        "|mismatchKind=" + asText(frontAfterFirst.rendererShadowDrawMismatchKind) +
        "|mismatchIndex=" + asText(frontAfterFirst.rendererShadowDrawMismatchIndex) +
        "|mismatchDetails=" + asText(frontAfterFirst.rendererShadowDrawMismatchDetails) +
        "|hashMatchesStaging=" + asText(frontAfterFirst.rendererShadowDrawHashMatchesStaging)
      );
      lines.add(
        "player.rendererFrontState.rendererOffscreenDraw" +
        "|ran=" + asText(frontAfterFirst.rendererOffscreenDrawRan) +
        "|consumed=" + asText(frontAfterFirst.rendererOffscreenDrawConsumed) +
        "|source=" + asText(frontAfterFirst.rendererOffscreenDrawSource) +
        "|width=" + asText(frontAfterFirst.rendererOffscreenDrawWidth) +
        "|height=" + asText(frontAfterFirst.rendererOffscreenDrawHeight) +
        "|tileGridW=" + asText(frontAfterFirst.rendererOffscreenDrawTileGridW) +
        "|tileGridH=" + asText(frontAfterFirst.rendererOffscreenDrawTileGridH) +
        "|commandCount=" + asText(frontAfterFirst.rendererOffscreenDrawCommandCount) +
        "|triangleCount=" + asText(frontAfterFirst.rendererOffscreenDrawTriangleCount) +
        "|cellCount=" + asText(frontAfterFirst.rendererOffscreenDrawCellCount) +
        "|coveredTileCount=" + asText(frontAfterFirst.rendererOffscreenDrawCoveredTileCount) +
        "|alphaNonZeroTileCount=" + asText(frontAfterFirst.rendererOffscreenDrawAlphaNonZeroTileCount) +
        "|alphaAccum=" + asText(frontAfterFirst.rendererOffscreenDrawAlphaAccum) +
        "|boundsMinX=" + asText(frontAfterFirst.rendererOffscreenDrawBoundsMinX) +
        "|boundsMinY=" + asText(frontAfterFirst.rendererOffscreenDrawBoundsMinY) +
        "|boundsMaxX=" + asText(frontAfterFirst.rendererOffscreenDrawBoundsMaxX) +
        "|boundsMaxY=" + asText(frontAfterFirst.rendererOffscreenDrawBoundsMaxY) +
        "|coverageHash=" + asText(frontAfterFirst.rendererOffscreenDrawCoverageHash) +
        "|alphaHash=" + asText(frontAfterFirst.rendererOffscreenDrawAlphaHash) +
        "|compositeHash=" + asText(frontAfterFirst.rendererOffscreenDrawCompositeHash) +
        "|firstTileSample=" + asText(frontAfterFirst.rendererOffscreenDrawFirstTileSample) +
        "|lastTileSample=" + asText(frontAfterFirst.rendererOffscreenDrawLastTileSample) +
        "|firstAlphaTileSample=" + asText(frontAfterFirst.rendererOffscreenDrawFirstAlphaTileSample) +
        "|mismatchKind=" + asText(frontAfterFirst.rendererOffscreenDrawMismatchKind) +
        "|mismatchIndex=" + asText(frontAfterFirst.rendererOffscreenDrawMismatchIndex) +
        "|mismatchDetails=" + asText(frontAfterFirst.rendererOffscreenDrawMismatchDetails)
      );
      lines.add(
        "player.rendererFrontState.rendererDiagnosticBridge" +
        "|built=" + asText(frontAfterFirst.rendererDiagnosticBridgeBuilt) +
        "|wouldDraw=" + asText(frontAfterFirst.rendererDiagnosticBridgeWouldDraw) +
        "|fallbackStillUsed=" + asText(frontAfterFirst.rendererDiagnosticBridgeFallbackStillUsed) +
        "|source=" + asText(frontAfterFirst.rendererDiagnosticBridgeSource) +
        "|targetWidth=" + asText(frontAfterFirst.rendererDiagnosticBridgeTargetWidth) +
        "|targetHeight=" + asText(frontAfterFirst.rendererDiagnosticBridgeTargetHeight) +
        "|compatibleWithLayerTarget=" + asText(frontAfterFirst.rendererDiagnosticBridgeCompatibleWithLayerTarget) +
        "|compatibleDetail=" + asText(frontAfterFirst.rendererDiagnosticBridgeCompatibleWithLayerTargetDetail) +
        "|commandCount=" + asText(frontAfterFirst.rendererDiagnosticBridgeCommandCount) +
        "|cellCount=" + asText(frontAfterFirst.rendererDiagnosticBridgeCellCount) +
        "|triangleCount=" + asText(frontAfterFirst.rendererDiagnosticBridgeTriangleCount) +
        "|coveredTileCount=" + asText(frontAfterFirst.rendererDiagnosticBridgeCoveredTileCount) +
        "|alphaNonZeroTileCount=" + asText(frontAfterFirst.rendererDiagnosticBridgeAlphaNonZeroTileCount) +
        "|alphaAccum=" + asText(frontAfterFirst.rendererDiagnosticBridgeAlphaAccum) +
        "|coverageHash=" + asText(frontAfterFirst.rendererDiagnosticBridgeCoverageHash) +
        "|alphaHash=" + asText(frontAfterFirst.rendererDiagnosticBridgeAlphaHash) +
        "|compositeHash=" + asText(frontAfterFirst.rendererDiagnosticBridgeCompositeHash) +
        "|boundsMinX=" + asText(frontAfterFirst.rendererDiagnosticBridgeBoundsMinX) +
        "|boundsMinY=" + asText(frontAfterFirst.rendererDiagnosticBridgeBoundsMinY) +
        "|boundsMaxX=" + asText(frontAfterFirst.rendererDiagnosticBridgeBoundsMaxX) +
        "|boundsMaxY=" + asText(frontAfterFirst.rendererDiagnosticBridgeBoundsMaxY) +
        "|blendSummary=" + asText(frontAfterFirst.rendererDiagnosticBridgeBlendModeSummary) +
        "|alphaSummary=" + asText(frontAfterFirst.rendererDiagnosticBridgeAlphaModeSummary) +
        "|drawTargetCompat=" + asText(frontAfterFirst.rendererDiagnosticBridgeDrawTargetCompatNote) +
        "|firstTileSample=" + asText(frontAfterFirst.rendererDiagnosticBridgeFirstTileSample) +
        "|lastTileSample=" + asText(frontAfterFirst.rendererDiagnosticBridgeLastTileSample) +
        "|firstAlphaTileSample=" + asText(frontAfterFirst.rendererDiagnosticBridgeFirstAlphaTileSample) +
        "|tileGridW=" + asText(frontAfterFirst.rendererDiagnosticBridgeTileGridW) +
        "|tileGridH=" + asText(frontAfterFirst.rendererDiagnosticBridgeTileGridH) +
        "|mismatchKind=" + asText(frontAfterFirst.rendererDiagnosticBridgeMismatchKind) +
        "|mismatchIndex=" + asText(frontAfterFirst.rendererDiagnosticBridgeMismatchIndex) +
        "|mismatchDetails=" + asText(frontAfterFirst.rendererDiagnosticBridgeMismatchDetails)
      );
      {
        var timeSem = frontBefore.motionTimeSemantics;
        lines.add(
          "player.rendererFrontState.timeSemantics" +
          "|probed=" + asText(timeSem !== void ? timeSem.probed : "void") +
          "|nestedMotionCount=" + asText(timeSem !== void ? timeSem.nestedMotionCount : "void") +
          "|timeOffsetNonzeroCount=" + asText(timeSem !== void ? timeSem.timeOffsetNonzeroCount : "void") +
          "|parentTickSample=" + asText(timeSem !== void ? timeSem.parentTickSample : "void") +
          "|childEvalTickSample=" + asText(timeSem !== void ? timeSem.childEvalTickSample : "void") +
          "|timeOffsetSample=" + asText(timeSem !== void ? timeSem.timeOffsetSample : "void") +
          "|requestedTickSample=" + asText(timeSem !== void ? timeSem.requestedTickSample : "void") +
          "|effectiveTickSample=" + asText(timeSem !== void ? timeSem.effectiveTickSample : "void") +
          "|twoFrameHoldTickSample=" + asText(timeSem !== void ? timeSem.twoFrameHoldTickSample : "void") +
          "|firstNestedMotionPath=" + asText(timeSem !== void ? timeSem.firstNestedMotionPath : "void") +
          "|timeOffsetConsumed=" + asText(timeSem !== void ? timeSem.timeOffsetConsumed : "void") +
          "|selfSyncTimeClamped=" + asText(timeSem !== void ? timeSem.selfSyncTimeClamped : "void") +
          "|twoFrameSpecialApplied=" + asText(timeSem !== void ? timeSem.twoFrameSpecialApplied : "void") +
          "|tickProbeCount=" + asText(timeSem !== void ? timeSem.tickProbeCount : "void") +
          "|metadataNestedMotionRefCount=" + asText(timeSem !== void ? timeSem.metadataNestedMotionRefCount : "void") +
          "|metadataTimeOffsetNonzeroCount=" + asText(timeSem !== void ? timeSem.metadataTimeOffsetNonzeroCount : "void") +
          "|skipReason=" + asText(timeSem !== void ? timeSem.skipReason : "void") +
          "|childEvalTickMatch=" + asText(timeSem !== void ? timeSem.childEvalTickMatch : "void")
        );
      }
      {
        var limSem = frontBefore.motionLimitSemantics;
        lines.add(
          "player.rendererFrontState.limitSemantics" +
          "|probed=" + asText(limSem !== void ? limSem.probed : "void") +
          "|nanCoordCount=" + asText(limSem !== void ? limSem.nanCoordCount : "void") +
          "|infCoordCount=" + asText(limSem !== void ? limSem.infCoordCount : "void") +
          "|type12LimInheritCount=" + asText(limSem !== void ? limSem.type12LimInheritCount : "void") +
          "|nondrawableLimInheritCount=" + asText(limSem !== void ? limSem.nondrawableLimInheritCount : "void") +
          "|childLimPropCount=" + asText(limSem !== void ? limSem.childLimPropCount : "void") +
          "|sampleParentLimOriginX=" + asText(limSem !== void ? limSem.sampleParentLimOriginX : "void") +
          "|sampleParentLimOriginY=" + asText(limSem !== void ? limSem.sampleParentLimOriginY : "void") +
          "|sampleParentLimWidth=" + asText(limSem !== void ? limSem.sampleParentLimWidth : "void") +
          "|sampleParentLimHeight=" + asText(limSem !== void ? limSem.sampleParentLimHeight : "void") +
          "|sampleChildLimOriginX=" + asText(limSem !== void ? limSem.sampleChildLimOriginX : "void") +
          "|sampleChildLimOriginY=" + asText(limSem !== void ? limSem.sampleChildLimOriginY : "void") +
          "|sampleChildLimWidth=" + asText(limSem !== void ? limSem.sampleChildLimWidth : "void") +
          "|sampleChildLimHeight=" + asText(limSem !== void ? limSem.sampleChildLimHeight : "void") +
          "|sampleFrameOriginX=" + asText(limSem !== void ? limSem.sampleFrameOriginX : "void") +
          "|sampleFrameOriginY=" + asText(limSem !== void ? limSem.sampleFrameOriginY : "void") +
          "|sampleFrameWidth=" + asText(limSem !== void ? limSem.sampleFrameWidth : "void") +
          "|sampleFrameHeight=" + asText(limSem !== void ? limSem.sampleFrameHeight : "void") +
          "|sampleCoordBeforeX=" + asText(limSem !== void ? limSem.sampleCoordBeforeX : "void") +
          "|sampleCoordBeforeY=" + asText(limSem !== void ? limSem.sampleCoordBeforeY : "void") +
          "|sampleCoordAfterX=" + asText(limSem !== void ? limSem.sampleCoordAfterX : "void") +
          "|sampleCoordAfterY=" + asText(limSem !== void ? limSem.sampleCoordAfterY : "void") +
          "|nanInfPathVerified=" + asText(limSem !== void ? limSem.nanInfPathVerified : "void") +
          "|metadataSurveyFrameCount=" + asText(limSem !== void ? limSem.metadataSurveyFrameCount : "void") +
          "|metadataSurveyNanCandidateCount=" + asText(limSem !== void ? limSem.metadataSurveyNanCandidateCount : "void") +
          "|metadataSurveyInfCandidateCount=" + asText(limSem !== void ? limSem.metadataSurveyInfCandidateCount : "void") +
          "|singleFrameNormalizeCount=" + asText(limSem !== void ? limSem.singleFrameNormalizeCount : "void") +
          "|interpolationFramePairCount=" + asText(limSem !== void ? limSem.interpolationFramePairCount : "void") +
          "|coordInterpolationCount=" + asText(limSem !== void ? limSem.coordInterpolationCount : "void") +
          "|interpolationNormalizeCount=" + asText(limSem !== void ? limSem.interpolationNormalizeCount : "void") +
          "|skipReason=" + asText(limSem !== void ? limSem.skipReason : "void")
        );
      }
      {
        var rmSem = frontBefore.motionRenderMethodSemantics;
        lines.add(
          "player.rendererFrontState.renderMethodSemantics" +
          "|probed=" + asText(rmSem !== void ? rmSem.probed : "void") +
          "|renderMethodStackBuilt=" + asText(rmSem !== void ? rmSem.renderMethodStackBuilt : "void") +
          "|layoutMergeCount=" + asText(rmSem !== void ? rmSem.layoutMergeCount : "void") +
          "|drawItemType2Count=" + asText(rmSem !== void ? rmSem.drawItemType2Count : "void") +
          "|drawItemType1Count=" + asText(rmSem !== void ? rmSem.drawItemType1Count : "void") +
          "|nestedMotionRenderPassCount=" + asText(rmSem !== void ? rmSem.nestedMotionRenderPassCount : "void") +
          "|totalItems=" + asText(rmSem !== void ? rmSem.totalItems : "void") +
          "|firstSampleType=" + asText(rmSem !== void ? rmSem.firstSampleType : "void") +
          "|firstSampleLabel=" + asText(rmSem !== void ? rmSem.firstSampleLabel : "void") +
          "|firstSampleOriginX=" + asText(rmSem !== void ? rmSem.firstSampleOriginX : "void") +
          "|firstSampleOriginY=" + asText(rmSem !== void ? rmSem.firstSampleOriginY : "void") +
          "|firstSampleWidth=" + asText(rmSem !== void ? rmSem.firstSampleWidth : "void") +
          "|firstSampleHeight=" + asText(rmSem !== void ? rmSem.firstSampleHeight : "void") +
          "|firstSampleOpacity=" + asText(rmSem !== void ? rmSem.firstSampleOpacity : "void") +
          "|firstSampleHasControlPoints=" + asText(rmSem !== void ? rmSem.firstSampleHasControlPoints : "void") +
          "|surfaceCount=" + asText(rmSem !== void ? rmSem.surfaceCount : "void") +
          "|itemWithSurfaceCount=" + asText(rmSem !== void ? rmSem.itemWithSurfaceCount : "void") +
          "|firstSampleSurfaceCount=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceCount : "void") +
          "|firstSampleSurfaceOriginX=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceOriginX : "void") +
          "|firstSampleSurfaceOriginY=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceOriginY : "void") +
          "|firstSampleSurfaceOriginW=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceOriginW : "void") +
          "|firstSampleSurfaceOriginH=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceOriginH : "void") +
          "|firstSampleSurfaceOpa=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceOpa : "void") +
          "|firstSampleSurfaceType=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceType : "void") +
          "|firstSampleSurfaceMat00=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceMat00 : "void") +
          "|firstSampleSurfaceMat11=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceMat11 : "void") +
          "|firstSampleSurfaceHasStencil=" + asText(rmSem !== void ? rmSem.firstSampleSurfaceHasStencil : "void") +
          "|metadataSurveyFrameCount=" + asText(rmSem !== void ? rmSem.metadataSurveyFrameCount : "void") +
          "|metadataSurveyBpCandidateCount=" + asText(rmSem !== void ? rmSem.metadataSurveyBpCandidateCount : "void") +
          "|linkedCommandCount=" + asText(rmSem !== void ? rmSem.linkedCommandCount : "void") +
          "|linkedLayoutCount=" + asText(rmSem !== void ? rmSem.linkedLayoutCount : "void") +
          "|rendererCommandSource=" + asText(rmSem !== void ? rmSem.rendererCommandSource : "void") +
          "|rendererCommandConsumedIR=" + asText(rmSem !== void ? rmSem.rendererCommandConsumedIR : "void") +
          "|consumedType1CommandCount=" + asText(rmSem !== void ? rmSem.consumedType1CommandCount : "void") +
          "|consumedType2CommandCount=" + asText(rmSem !== void ? rmSem.consumedType2CommandCount : "void") +
          "|consumedType3CommandCount=" + asText(rmSem !== void ? rmSem.consumedType3CommandCount : "void") +
          "|m2SelfTested=" + asText(rmSem !== void ? rmSem.m2SelfTested : "void") +
          "|m2SelfTestPassed=" + asText(rmSem !== void ? rmSem.m2SelfTestPassed : "void") +
          "|m2SingleSurfaceItemCount=" + asText(rmSem !== void ? rmSem.m2SingleSurfaceItemCount : "void") +
          "|m2UnsupportedDemuxCount=" + asText(rmSem !== void ? rmSem.m2UnsupportedDemuxCount : "void") +
          "|m2SampleMaxAbsDelta=" + asText(rmSem !== void ? rmSem.m2SampleMaxAbsError : "void") +
          "|m2SampleMat00=" + asText(rmSem !== void ? rmSem.m2SampleMat00 : "void") +
          "|m2SampleMat11=" + asText(rmSem !== void ? rmSem.m2SampleMat11 : "void") +
          "|m2SampleMat03=" + asText(rmSem !== void ? rmSem.m2SampleMat03 : "void") +
          "|m2SampleMat13=" + asText(rmSem !== void ? rmSem.m2SampleMat13 : "void") +
          "|m3SelfTested=" + asText(rmSem !== void ? rmSem.m3SelfTested : "void") +
          "|m3SelfTestPassed=" + asText(rmSem !== void ? rmSem.m3SelfTestPassed : "void") +
          "|m3MultiSurfaceItemCount=" + asText(rmSem !== void ? rmSem.m3MultiSurfaceItemCount : "void") +
          "|m3DemuxResolvedCount=" + asText(rmSem !== void ? rmSem.m3DemuxResolvedCount : "void") +
          "|m3SampleSurfaceCount=" + asText(rmSem !== void ? rmSem.m3SampleSurfaceCount : "void") +
          "|m3SampleMaxAbsDelta=" + asText(rmSem !== void ? rmSem.m3SampleMaxAbsError : "void") +
          "|m3SampleMat00=" + asText(rmSem !== void ? rmSem.m3SampleMat00 : "void") +
          "|m3SampleMat11=" + asText(rmSem !== void ? rmSem.m3SampleMat11 : "void") +
          "|m3SampleMat03=" + asText(rmSem !== void ? rmSem.m3SampleMat03 : "void") +
          "|m3SampleMat13=" + asText(rmSem !== void ? rmSem.m3SampleMat13 : "void") +
          "|m4SelfTested=" + asText(rmSem !== void ? rmSem.m4SelfTested : "void") +
          "|m4SelfTestPassed=" + asText(rmSem !== void ? rmSem.m4SelfTestPassed : "void") +
          "|m4SurfaceChainCommandCount=" + asText(rmSem !== void ? rmSem.m4SurfaceChainCommandCount : "void") +
          "|m4MaxSurfaceChainLength=" + asText(rmSem !== void ? rmSem.m4MaxSurfaceChainLength : "void") +
          "|m4RemappedVertexCount=" + asText(rmSem !== void ? rmSem.m4RemappedVertexCount : "void") +
          "|m4ViewportTransformedVertexCount=" + asText(rmSem !== void ? rmSem.m4ViewportTransformedVertexCount : "void") +
          "|m4SampleNdcX=" + asText(rmSem !== void ? rmSem.m4SampleNdcX : "void") +
          "|m4SampleNdcY=" + asText(rmSem !== void ? rmSem.m4SampleNdcY : "void") +
          "|m4SamplePixelX=" + asText(rmSem !== void ? rmSem.m4SamplePixelX : "void") +
          "|m4SamplePixelY=" + asText(rmSem !== void ? rmSem.m4SamplePixelY : "void") +
          "|m4SampleMaxAbsDelta=" + asText(rmSem !== void ? rmSem.m4SampleMaxAbsError : "void") +
          "|m5SelfTested=" + asText(rmSem !== void ? rmSem.m5SelfTested : "void") +
          "|m5SelfTestPassed=" + asText(rmSem !== void ? rmSem.m5SelfTestPassed : "void") +
          "|m5Type1SurfaceCount=" + asText(rmSem !== void ? rmSem.m5Type1SurfaceCount : "void") +
          "|m5ControlPointSurfaceConsumed=" + asText(rmSem !== void ? rmSem.m5ControlPointSurfaceConsumed : "void") +
          "|m5SampleAffinePixelX=" + asText(rmSem !== void ? rmSem.m5SampleAffinePixelX : "void") +
          "|m5SampleAffinePixelY=" + asText(rmSem !== void ? rmSem.m5SampleAffinePixelY : "void") +
          "|m5SampleDeformedPixelX=" + asText(rmSem !== void ? rmSem.m5SampleDeformedPixelX : "void") +
          "|m5SampleDeformedPixelY=" + asText(rmSem !== void ? rmSem.m5SampleDeformedPixelY : "void") +
          "|m5SampleDeviationDist=" + asText(rmSem !== void ? rmSem.m5SampleDeviationDist : "void") +
          "|m5SampleControlPt1X=" + asText(rmSem !== void ? rmSem.m5SampleControlPt1X : "void") +
          "|m5SampleControlPt1Y=" + asText(rmSem !== void ? rmSem.m5SampleControlPt1Y : "void") +
          "|skipReason=" + asText(rmSem !== void ? rmSem.skipReason : "void")
        );
      }
      {
        var affSem = frontBefore.motionAffineFrontMesh;
        lines.add(
          "player.rendererFrontState.affineFrontMesh" +
          "|probed=" + asText(affSem !== void ? affSem.probed : "void") +
          "|itemCount=" + asText(affSem !== void ? affSem.itemCount : "void") +
          "|affinePathItemCount=" + asText(affSem !== void ? affSem.affinePathItemCount : "void") +
          "|nonAxisAlignedItemCount=" + asText(affSem !== void ? affSem.nonAxisAlignedItemCount : "void") +
          "|affineSelfTested=" + asText(affSem !== void ? affSem.affineSelfTested : "void") +
          "|affineSelfTestPassed=" + asText(affSem !== void ? affSem.affineSelfTestPassed : "void") +
          "|affineSelfTestNonAxisAligned=" + asText(affSem !== void ? affSem.affineSelfTestNonAxisAligned : "void") +
          "|affineSelfTestShearOk=" + asText(affSem !== void ? affSem.affineSelfTestShearOk : "void") +
          "|affineSelfTestNestedOk=" + asText(affSem !== void ? affSem.affineSelfTestNestedOk : "void") +
          "|affineConsumerSelfTested=" + asText(affSem !== void ? affSem.affineConsumerSelfTested : "void") +
          "|affineConsumerSelfTestPassed=" + asText(affSem !== void ? affSem.affineConsumerSelfTestPassed : "void") +
          "|affineConsumerSelfTestNonAxisAligned=" + asText(affSem !== void ? affSem.affineConsumerSelfTestNonAxisAligned : "void") +
          "|affineConsumerUploadPrepared=" + asText(affSem !== void ? affSem.affineConsumerUploadPrepared : "void") +
          "|affineConsumerStagingPopulated=" + asText(affSem !== void ? affSem.affineConsumerStagingPopulated : "void") +
          "|affineConsumerShadowConsumed=" + asText(affSem !== void ? affSem.affineConsumerShadowConsumed : "void") +
          "|affineConsumerCommandCount=" + asText(affSem !== void ? affSem.affineConsumerCommandCount : "void") +
          "|affineConsumerVertexCount=" + asText(affSem !== void ? affSem.affineConsumerVertexCount : "void") +
          "|affineConsumerIndexCount=" + asText(affSem !== void ? affSem.affineConsumerIndexCount : "void") +
          "|affineConsumerCellCount=" + asText(affSem !== void ? affSem.affineConsumerCellCount : "void") +
          "|affineConsumerTriangleCount=" + asText(affSem !== void ? affSem.affineConsumerTriangleCount : "void") +
          "|rotationConsumed=" + asText(affSem !== void ? affSem.rotationConsumed : "void") +
          "|shearConsumed=" + asText(affSem !== void ? affSem.shearConsumed : "void") +
          "|affinePositionGenerated=" + asText(affSem !== void ? affSem.affinePositionGenerated : "void") +
          "|sampleAngle=" + asText(affSem !== void ? affSem.sampleAngle : "void") +
          "|sampleSx=" + asText(affSem !== void ? affSem.sampleSx : "void") +
          "|sampleSy=" + asText(affSem !== void ? affSem.sampleSy : "void") +
          "|sampleOx=" + asText(affSem !== void ? affSem.sampleOx : "void") +
          "|sampleOy=" + asText(affSem !== void ? affSem.sampleOy : "void") +
          "|sampleIconOriginX=" + asText(affSem !== void ? affSem.sampleIconOriginX : "void") +
          "|sampleIconOriginY=" + asText(affSem !== void ? affSem.sampleIconOriginY : "void") +
          "|sampleIconWidth=" + asText(affSem !== void ? affSem.sampleIconWidth : "void") +
          "|sampleIconHeight=" + asText(affSem !== void ? affSem.sampleIconHeight : "void") +
          "|sampleQ0x=" + asText(affSem !== void ? affSem.sampleQ0x : "void") +
          "|sampleQ0y=" + asText(affSem !== void ? affSem.sampleQ0y : "void") +
          "|sampleQ1x=" + asText(affSem !== void ? affSem.sampleQ1x : "void") +
          "|sampleQ1y=" + asText(affSem !== void ? affSem.sampleQ1y : "void") +
          "|sampleQ2x=" + asText(affSem !== void ? affSem.sampleQ2x : "void") +
          "|sampleQ2y=" + asText(affSem !== void ? affSem.sampleQ2y : "void") +
          "|sampleQ3x=" + asText(affSem !== void ? affSem.sampleQ3x : "void") +
          "|sampleQ3y=" + asText(affSem !== void ? affSem.sampleQ3y : "void") +
          "|sampleAabbLeft=" + asText(affSem !== void ? affSem.sampleAabbLeft : "void") +
          "|sampleAabbTop=" + asText(affSem !== void ? affSem.sampleAabbTop : "void") +
          "|sampleAabbWidth=" + asText(affSem !== void ? affSem.sampleAabbWidth : "void") +
          "|sampleAabbHeight=" + asText(affSem !== void ? affSem.sampleAabbHeight : "void") +
          "|consumerSelfTestMismatchKind=" + asText(affSem !== void ? affSem.consumerSelfTestMismatchKind : "void") +
          "|consumerSelfTestDetails=" + asText(affSem !== void ? affSem.consumerSelfTestDetails : "void") +
          "|skipReason=" + asText(affSem !== void ? affSem.skipReason : "void")
        );
      }
      {
        var defSem = frontBefore.motionMeshDeformation;
        lines.add(
          "player.rendererFrontState.meshDeformation" +
          "|probed=" + asText(defSem !== void ? defSem.probed : "void") +
          "|type1ItemCount=" + asText(defSem !== void ? defSem.type1ItemCount : "void") +
          "|type1CommandCount=" + asText(defSem !== void ? defSem.type1CommandCount : "void") +
          "|bpFrameCount=" + asText(defSem !== void ? defSem.bpFrameCount : "void") +
          "|meshDeformSelfTested=" + asText(defSem !== void ? defSem.meshDeformSelfTested : "void") +
          "|meshDeformSelfTestPassed=" + asText(defSem !== void ? defSem.meshDeformSelfTestPassed : "void") +
          "|meshDeformConsumerSelfTested=" + asText(defSem !== void ? defSem.meshDeformConsumerSelfTested : "void") +
          "|meshDeformConsumerSelfTestPassed=" + asText(defSem !== void ? defSem.meshDeformConsumerSelfTestPassed : "void") +
          "|meshDeformConsumerCommandCount=" + asText(defSem !== void ? defSem.meshDeformConsumerCommandCount : "void") +
          "|meshDeformConsumerVertexCount=" + asText(defSem !== void ? defSem.meshDeformConsumerVertexCount : "void") +
          "|meshDeformConsumerIndexCount=" + asText(defSem !== void ? defSem.meshDeformConsumerIndexCount : "void") +
          "|meshDeformConsumerCellCount=" + asText(defSem !== void ? defSem.meshDeformConsumerCellCount : "void") +
          "|meshDeformConsumerTriangleCount=" + asText(defSem !== void ? defSem.meshDeformConsumerTriangleCount : "void") +
          "|meshDeformConsumerUploadPrepared=" + asText(defSem !== void ? defSem.meshDeformConsumerUploadPrepared : "void") +
          "|meshDeformConsumerStagingPopulated=" + asText(defSem !== void ? defSem.meshDeformConsumerStagingPopulated : "void") +
          "|meshDeformConsumerShadowConsumed=" + asText(defSem !== void ? defSem.meshDeformConsumerShadowConsumed : "void") +
          "|meshDeformInteriorDeviated=" + asText(defSem !== void ? defSem.meshDeformInteriorDeviated : "void") +
          "|sampleInteriorAffineX=" + asText(defSem !== void ? defSem.sampleInteriorAffineX : "void") +
          "|sampleInteriorAffineY=" + asText(defSem !== void ? defSem.sampleInteriorAffineY : "void") +
          "|sampleInteriorDeformedX=" + asText(defSem !== void ? defSem.sampleInteriorDeformedX : "void") +
          "|sampleInteriorDeformedY=" + asText(defSem !== void ? defSem.sampleInteriorDeformedY : "void") +
          "|sampleInteriorDeviationDist=" + asText(defSem !== void ? defSem.sampleInteriorDeviationDist : "void") +
          "|sampleBp0=" + asText(defSem !== void ? defSem.sampleBp0 : "void") +
          "|sampleBp1=" + asText(defSem !== void ? defSem.sampleBp1 : "void") +
          "|sampleBp30=" + asText(defSem !== void ? defSem.sampleBp30 : "void") +
          "|sampleBp31=" + asText(defSem !== void ? defSem.sampleBp31 : "void") +
          "|consumerSelfTestMismatchKind=" + asText(defSem !== void ? defSem.consumerSelfTestMismatchKind : "void") +
          "|consumerSelfTestDetails=" + asText(defSem !== void ? defSem.consumerSelfTestDetails : "void") +
          "|skipReason=" + asText(defSem !== void ? defSem.skipReason : "void")
        );
      }
      pRenderer.draw(drawLayer);
      var frontAfter = pRenderer.getRendererFrontState();
      {
        var rmSemAfter = frontAfter.motionRenderMethodSemantics;
        lines.add(
          "player.rendererFrontState.renderMethodSemantics" +
          "|probed=" + asText(rmSemAfter !== void ? rmSemAfter.probed : "void") +
          "|renderMethodStackBuilt=" + asText(rmSemAfter !== void ? rmSemAfter.renderMethodStackBuilt : "void") +
          "|layoutMergeCount=" + asText(rmSemAfter !== void ? rmSemAfter.layoutMergeCount : "void") +
          "|drawItemType2Count=" + asText(rmSemAfter !== void ? rmSemAfter.drawItemType2Count : "void") +
          "|drawItemType1Count=" + asText(rmSemAfter !== void ? rmSemAfter.drawItemType1Count : "void") +
          "|nestedMotionRenderPassCount=" + asText(rmSemAfter !== void ? rmSemAfter.nestedMotionRenderPassCount : "void") +
          "|totalItems=" + asText(rmSemAfter !== void ? rmSemAfter.totalItems : "void") +
          "|firstSampleType=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleType : "void") +
          "|firstSampleLabel=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleLabel : "void") +
          "|firstSampleOriginX=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleOriginX : "void") +
          "|firstSampleOriginY=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleOriginY : "void") +
          "|firstSampleWidth=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleWidth : "void") +
          "|firstSampleHeight=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleHeight : "void") +
          "|firstSampleOpacity=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleOpacity : "void") +
          "|firstSampleHasControlPoints=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleHasControlPoints : "void") +
          "|surfaceCount=" + asText(rmSemAfter !== void ? rmSemAfter.surfaceCount : "void") +
          "|itemWithSurfaceCount=" + asText(rmSemAfter !== void ? rmSemAfter.itemWithSurfaceCount : "void") +
          "|firstSampleSurfaceCount=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceCount : "void") +
          "|firstSampleSurfaceOriginX=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceOriginX : "void") +
          "|firstSampleSurfaceOriginY=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceOriginY : "void") +
          "|firstSampleSurfaceOriginW=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceOriginW : "void") +
          "|firstSampleSurfaceOriginH=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceOriginH : "void") +
          "|firstSampleSurfaceOpa=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceOpa : "void") +
          "|firstSampleSurfaceType=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceType : "void") +
          "|firstSampleSurfaceMat00=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceMat00 : "void") +
          "|firstSampleSurfaceMat11=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceMat11 : "void") +
          "|firstSampleSurfaceHasStencil=" + asText(rmSemAfter !== void ? rmSemAfter.firstSampleSurfaceHasStencil : "void") +
          "|metadataSurveyFrameCount=" + asText(rmSemAfter !== void ? rmSemAfter.metadataSurveyFrameCount : "void") +
          "|metadataSurveyBpCandidateCount=" + asText(rmSemAfter !== void ? rmSemAfter.metadataSurveyBpCandidateCount : "void") +
          "|linkedCommandCount=" + asText(rmSemAfter !== void ? rmSemAfter.linkedCommandCount : "void") +
          "|linkedLayoutCount=" + asText(rmSemAfter !== void ? rmSemAfter.linkedLayoutCount : "void") +
          "|rendererCommandSource=" + asText(rmSemAfter !== void ? rmSemAfter.rendererCommandSource : "void") +
          "|rendererCommandConsumedIR=" + asText(rmSemAfter !== void ? rmSemAfter.rendererCommandConsumedIR : "void") +
          "|consumedType1CommandCount=" + asText(rmSemAfter !== void ? rmSemAfter.consumedType1CommandCount : "void") +
          "|consumedType2CommandCount=" + asText(rmSemAfter !== void ? rmSemAfter.consumedType2CommandCount : "void") +
          "|consumedType3CommandCount=" + asText(rmSemAfter !== void ? rmSemAfter.consumedType3CommandCount : "void") +
          "|m2SelfTested=" + asText(rmSemAfter !== void ? rmSemAfter.m2SelfTested : "void") +
          "|m2SelfTestPassed=" + asText(rmSemAfter !== void ? rmSemAfter.m2SelfTestPassed : "void") +
          "|m2SingleSurfaceItemCount=" + asText(rmSemAfter !== void ? rmSemAfter.m2SingleSurfaceItemCount : "void") +
          "|m2UnsupportedDemuxCount=" + asText(rmSemAfter !== void ? rmSemAfter.m2UnsupportedDemuxCount : "void") +
          "|m2SampleMaxAbsDelta=" + asText(rmSemAfter !== void ? rmSemAfter.m2SampleMaxAbsError : "void") +
          "|m2SampleMat00=" + asText(rmSemAfter !== void ? rmSemAfter.m2SampleMat00 : "void") +
          "|m2SampleMat11=" + asText(rmSemAfter !== void ? rmSemAfter.m2SampleMat11 : "void") +
          "|m2SampleMat03=" + asText(rmSemAfter !== void ? rmSemAfter.m2SampleMat03 : "void") +
          "|m2SampleMat13=" + asText(rmSemAfter !== void ? rmSemAfter.m2SampleMat13 : "void") +
          "|m3SelfTested=" + asText(rmSemAfter !== void ? rmSemAfter.m3SelfTested : "void") +
          "|m3SelfTestPassed=" + asText(rmSemAfter !== void ? rmSemAfter.m3SelfTestPassed : "void") +
          "|m3MultiSurfaceItemCount=" + asText(rmSemAfter !== void ? rmSemAfter.m3MultiSurfaceItemCount : "void") +
          "|m3DemuxResolvedCount=" + asText(rmSemAfter !== void ? rmSemAfter.m3DemuxResolvedCount : "void") +
          "|m3SampleSurfaceCount=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleSurfaceCount : "void") +
          "|m3SampleMaxAbsDelta=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleMaxAbsError : "void") +
          "|m3SampleMat00=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleMat00 : "void") +
          "|m3SampleMat11=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleMat11 : "void") +
          "|m3SampleMat03=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleMat03 : "void") +
          "|m3SampleMat13=" + asText(rmSemAfter !== void ? rmSemAfter.m3SampleMat13 : "void") +
          "|m4SelfTested=" + asText(rmSemAfter !== void ? rmSemAfter.m4SelfTested : "void") +
          "|m4SelfTestPassed=" + asText(rmSemAfter !== void ? rmSemAfter.m4SelfTestPassed : "void") +
          "|m4SurfaceChainCommandCount=" + asText(rmSemAfter !== void ? rmSemAfter.m4SurfaceChainCommandCount : "void") +
          "|m4MaxSurfaceChainLength=" + asText(rmSemAfter !== void ? rmSemAfter.m4MaxSurfaceChainLength : "void") +
          "|m4RemappedVertexCount=" + asText(rmSemAfter !== void ? rmSemAfter.m4RemappedVertexCount : "void") +
          "|m4ViewportTransformedVertexCount=" + asText(rmSemAfter !== void ? rmSemAfter.m4ViewportTransformedVertexCount : "void") +
          "|m4SampleNdcX=" + asText(rmSemAfter !== void ? rmSemAfter.m4SampleNdcX : "void") +
          "|m4SampleNdcY=" + asText(rmSemAfter !== void ? rmSemAfter.m4SampleNdcY : "void") +
          "|m4SamplePixelX=" + asText(rmSemAfter !== void ? rmSemAfter.m4SamplePixelX : "void") +
          "|m4SamplePixelY=" + asText(rmSemAfter !== void ? rmSemAfter.m4SamplePixelY : "void") +
          "|m4SampleMaxAbsDelta=" + asText(rmSemAfter !== void ? rmSemAfter.m4SampleMaxAbsError : "void") +
          "|m5SelfTested=" + asText(rmSemAfter !== void ? rmSemAfter.m5SelfTested : "void") +
          "|m5SelfTestPassed=" + asText(rmSemAfter !== void ? rmSemAfter.m5SelfTestPassed : "void") +
          "|m5Type1SurfaceCount=" + asText(rmSemAfter !== void ? rmSemAfter.m5Type1SurfaceCount : "void") +
          "|m5ControlPointSurfaceConsumed=" + asText(rmSemAfter !== void ? rmSemAfter.m5ControlPointSurfaceConsumed : "void") +
          "|m5SampleAffinePixelX=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleAffinePixelX : "void") +
          "|m5SampleAffinePixelY=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleAffinePixelY : "void") +
          "|m5SampleDeformedPixelX=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleDeformedPixelX : "void") +
          "|m5SampleDeformedPixelY=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleDeformedPixelY : "void") +
          "|m5SampleDeviationDist=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleDeviationDist : "void") +
          "|m5SampleControlPt1X=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleControlPt1X : "void") +
          "|m5SampleControlPt1Y=" + asText(rmSemAfter !== void ? rmSemAfter.m5SampleControlPt1Y : "void") +
          "|skipReason=" + asText(rmSemAfter !== void ? rmSemAfter.skipReason : "void")
        );
      }
      lines.add(
        "player.rendererFrontState.afterCacheDraw" +
        "|hadTarget=" + asText(frontAfter.lastDrawHadTarget) +
        "|loadedLayerImage=" + asText(frontAfter.lastDrawLoadedLayerImage) +
        "|fallback=" + asText(frontAfter.lastDrawUsedFallback) +
        "|cacheHit=" + asText(frontAfter.lastDrawCacheHit) +
        "|result=" + asText(frontAfter.lastDrawResult) +
        "|lastPath=" + asText(frontAfter.lastDrawPath) +
        "|lastFrame=" + asText(frontAfter.lastDrawFrame) +
        "|invocations=" + asText(frontAfter.drawInvocationCount) +
        "|actualDraws=" + asText(frontAfter.drawActualCount) +
        "|meshDivisionRatio=" + asText(frontAfter.meshDivisionRatio) +
        "|estimatedIndexCount=" + asText(frontAfter.estimatedIndexCount)
      );
      try { drawLayer.visible = false; drawLayer.update(0, 0, drawLayer.width, drawLayer.height); } catch(ignoreRendererLayer) {}

      try {
        var startResolve = pRenderer.resolveFrontHit(1153, 453);
        var missResolve = pRenderer.resolveFrontHit(513, 360);
        var firstResolveCandidate =
          startResolve.candidates !== void && startResolve.candidates.count > 0 ?
            startResolve.candidates[0] : void;
        var firstPointHitState =
          startResolve.pointHitObjectStates !== void && startResolve.pointHitObjectStates.count > 0 ?
            startResolve.pointHitObjectStates[0] : void;
        var firstPointDrawState =
          startResolve.pointDrawObjectStates !== void && startResolve.pointDrawObjectStates.count > 0 ?
            startResolve.pointDrawObjectStates[0] : void;
        var hitAreaCandidate = void;
        if (startResolve.candidates !== void) {
          for (var ri = 0; ri < startResolve.candidates.count; ri++) {
            var candidate = startResolve.candidates[ri];
            if (candidate.hitObjectName == "bt_start" && candidate.hitRole == "hit-area") {
              hitAreaCandidate = candidate;
              break;
            }
          }
        }
        lines.add(
          "player.rendererFrontState.resolveFrontHit" +
          "|stage=" + asText(startResolve.rendererStage) +
          "|frontHitShapeCount=" + asText(startResolve.frontHitShapeCount) +
          "|frontHitObjectStateCount=" + asText(startResolve.frontHitObjectStateCount) +
          "|startHit=" + asText(startResolve.hit) +
          "|startName=" + asText(startResolve.name) +
          "|startObject=" + asText(startResolve.hitObjectName) +
          "|startObjectPath=" + asText(startResolve.hitObjectPath) +
          "|startState=" + asText(startResolve.hitStateName) +
          "|startStateClass=" + asText(startResolve.hitStateClass) +
          "|startStateGroup=" + asText(startResolve.hitStateGroup) +
          "|startStatePath=" + asText(startResolve.hitStatePath) +
          "|startPart=" + asText(startResolve.hitPartName) +
          "|startRole=" + asText(startResolve.hitRole) +
          "|startProxy=" + asText(startResolve.layoutProxy) +
          "|startPriority=" + asText(startResolve.hitPriority) +
          "|startSourceIndex=" + asText(startResolve.sourceIndex) +
          "|startOverlap=" + asText(startResolve.overlapCount) +
          "|startPointHitObjectStateCount=" + asText(startResolve.pointHitObjectStateCount) +
          "|startPointDrawObjectStateCount=" + asText(startResolve.pointDrawObjectStateCount) +
          "|startPointHitObjectStatesCount=" + asText(startResolve.pointHitObjectStates !== void ? startResolve.pointHitObjectStates.count : "void") +
          "|startPointDrawObjectStatesCount=" + asText(startResolve.pointDrawObjectStates !== void ? startResolve.pointDrawObjectStates.count : "void") +
          "|startPointHitState=" + asText(firstPointHitState !== void ? firstPointHitState.name : "void") +
          "|startPointHitStateObject=" + asText(firstPointHitState !== void ? firstPointHitState.hitObjectName : "void") +
          "|startPointHitStateObjectPath=" + asText(firstPointHitState !== void ? firstPointHitState.hitObjectPath : "void") +
          "|startPointHitStateGroup=" + asText(firstPointHitState !== void ? firstPointHitState.hitStateGroup : "void") +
          "|startPointHitStatePath=" + asText(firstPointHitState !== void ? firstPointHitState.hitStatePath : "void") +
          "|startPointHitStateRole=" + asText(firstPointHitState !== void ? firstPointHitState.hitRole : "void") +
          "|startPointHitStateSource=" + asText(firstPointHitState !== void ? firstPointHitState.source : "void") +
          "|startPointHitStateSourceCount=" + asText(firstPointHitState !== void ? firstPointHitState.sourceCount : "void") +
          "|startPointHitStateShapeCount=" + asText(firstPointHitState !== void ? firstPointHitState.hitShapeCount : "void") +
          "|startPointHitStateDrawCount=" + asText(firstPointHitState !== void ? firstPointHitState.drawItemCount : "void") +
          "|startPointHitStateContextScore=" + asText(firstPointHitState !== void ? firstPointHitState.contextScore : "void") +
          "|startPointDrawState=" + asText(firstPointDrawState !== void ? firstPointDrawState.name : "void") +
          "|startPointDrawStateObject=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitObjectName : "void") +
          "|startPointDrawStateObjectPath=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitObjectPath : "void") +
          "|startPointDrawStateGroup=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitStateGroup : "void") +
          "|startPointDrawStatePath=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitStatePath : "void") +
          "|startPointDrawStateRole=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitRole : "void") +
          "|startPointDrawStateSource=" + asText(firstPointDrawState !== void ? firstPointDrawState.source : "void") +
          "|startPointDrawStateSourceCount=" + asText(firstPointDrawState !== void ? firstPointDrawState.sourceCount : "void") +
          "|startPointDrawStateShapeCount=" + asText(firstPointDrawState !== void ? firstPointDrawState.hitShapeCount : "void") +
          "|startPointDrawStateDrawCount=" + asText(firstPointDrawState !== void ? firstPointDrawState.drawItemCount : "void") +
          "|startPointDrawStateContextScore=" + asText(firstPointDrawState !== void ? firstPointDrawState.contextScore : "void") +
          "|startCandidateSampleCount=" + asText(startResolve.candidateSampleCount) +
          "|startFirstCandidate=" + asText(firstResolveCandidate !== void ? firstResolveCandidate.name : "void") +
          "|startFirstCandidateObject=" + asText(firstResolveCandidate !== void ? firstResolveCandidate.hitObjectName : "void") +
          "|startFirstCandidateRole=" + asText(firstResolveCandidate !== void ? firstResolveCandidate.hitRole : "void") +
          "|startFirstCandidateProxy=" + asText(firstResolveCandidate !== void ? firstResolveCandidate.layoutProxy : "void") +
          "|startHitAreaCandidate=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.name : "void") +
          "|startHitAreaObject=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.hitObjectName : "void") +
          "|startHitAreaRole=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.hitRole : "void") +
          "|startHitAreaProxy=" + asText(hitAreaCandidate !== void ? hitAreaCandidate.layoutProxy : "void") +
          "|startSemanticResolveMode=" + asText(startResolve.semanticResolveMode) +
          "|startSemanticObjectPath=" + asText(startResolve.semanticObjectPath) +
          "|startSemanticRole=" + asText(startResolve.semanticRole) +
          "|startSemanticSelection=" + asText(startResolve.semanticSelection) +
          "|missHit=" + asText(missResolve.hit) +
          "|missOverlap=" + asText(missResolve.overlapCount) +
          "|missInBounds=" + asText(missResolve.pointInPlayerBounds)
        );
      } catch(eResolve) {
        lines.add("player.rendererFrontState.resolveFrontHit|error=" + eResolve);
      }
    } catch(e) {
      lines.add("player.rendererFrontState.semantic|error=" + e);
    }

    return "OK motion_state\n" + lines.join("\n");
  } catch(e) {
    lines.add("fatal|error=" + errorText(e));
    return "ERR motion_state\n" + lines.join("\n");
  }
})()`;

(async () => {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setCacheEnabled(false);
  const log = createLogger();
  const consoleEvents = attachConsoleCapture(page, log, CONSOLE_PATTERN);

  try {
    log(`launch headed=${headed}`);
    await page.goto(`http://localhost:8085/?survey=motion_state&t=${Date.now()}`, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    });
    await waitForEngine(page);

    const engine = await getEngineSnapshot(page);
    const raw = await evalTJS(page, MOTION_SURVEY_TJS);
    const parsed = parseTjsTable(raw);
    const groups = buildMotionGroupSummary(parsed.rows);
    const summary = {
      survey: 'motion_state',
      ok: parsed.ok,
      engine,
      rows: parsed.rows,
      groups,
      raw: parsed.raw,
      consoleEvents,
      capturedAt: new Date().toISOString(),
    };
    writeJson(ARTIFACT, summary);
    const failedGroups = Object.entries(groups)
      .filter(([name]) => SELECTED_GROUP_SET.size === 0 || SELECTED_GROUP_SET.has(name))
      .filter(([, value]) => !value.ok)
      .map(([name]) => name);
    const selectedGroupResults = SELECTED_GROUP_SET.size > 0
      ? Object.fromEntries(Object.entries(groups).filter(([name]) => SELECTED_GROUP_SET.has(name)))
      : groups;
    log(`[MOTION-SURVEY] ${JSON.stringify({
      ok: summary.ok,
      rows: summary.rows.length,
      groups,
      selectedGroups: SELECTED_GROUPS,
      selectedGroupResults,
      artifact: ARTIFACT,
    })}`);
    log(`artifact=${ARTIFACT}`);
    if (!summary.ok) {
      throw new Error(`motion state TJS returned ${parsed.header}`);
    }
    if (failedGroups.length > 0) {
      throw new Error(`motion state group failure: ${failedGroups.join(', ')}`);
    }
    const successScope = SELECTED_GROUP_SET.size > 0
      ? `motion state selected groups captured: ${SELECTED_GROUPS.join(', ')}`
      : 'motion state baseline captured';
    log(`SUCCESS ${successScope}`);

    await finishBrowser(browser);
    process.exit(0);
  } catch (err) {
    log(`ERROR ${err.stack || err.message}`);
    if (!headed) await browser.close();
    process.exit(1);
  }
})();
