// The 3D view's mouse and pen: clicks and drags handed to the tool that's out, brush strokes, and the brush's ring.

import { TreeStroke, treeKinds, treeMaker } from "../tools/treeBrush";
import * as THREE from "three/webgpu";
import { toThree, toUnity, type V3 } from "../../core/coords";
import { history } from "../../map/history";
import { type Selection, useEditor } from "../../map/store";
import { ensureLayer, PaintStroke } from "../../paint/ground";
import { BrushStroke } from "../../sculpt/stroke/stroke";
import { settleShapes, shapesBusy, whenShapesSettled } from "../../terrain/shapes/shapes";
import { shapeAt } from "../../terrain/shapes/shapes/height";
import { terrain } from "../../terrain/terrain";
import { brushLook, snowLook } from "../render/terrainRenderer";
import { ScatterStroke, scatterTemplates } from "../tools/scatter";
import type { Engine } from "./engine";

// how long a frame may spend laying down sculpt dabs ( ms; at 240 Hz a frame is 4.2, drawing it about 1.5 )
const SCULPT_SHARE = 1.5;

export class ViewportInput {
  constructor( private engine: Engine ) {}

  private rightDown: { x: number; y: number; t: number } | null = null;
  // the Ramp brush's line, from where its stroke started
  private rampLine = new THREE.Line( new THREE.BufferGeometry().setFromPoints( [new THREE.Vector3(), new THREE.Vector3()] ), new THREE.LineBasicNodeMaterial( { color: 0xffb000, depthTest: false } ) );
  stroke:      BrushStroke | null = null;
  paintStroke: PaintStroke | null = null;
  // sculpt strokes let go but still being laid down ( a frame's share at a time ), oldest first
  private laying: BrushStroke[] = [];
  // where the last ground paint stroke ended ( Shift+click paints a straight line from there )
  private lastPaintAt: [number, number] | null = null;
  // the pen's pressure on the stroke under way ( 1 for a mouse )
  strokePressure = 1;
  // F / Shift+F: resizing the brush ( or its strength ) by moving the mouse, Blender style
  sizeDrag: { what: "radius" | "strength"; x0: number; v0: number; perPx: number } | null = null;
  // Object Mode's box select in the Assets workspace, while it's dragged
  private objBox: { x0: number; y0: number; extend: boolean; subtract: boolean } | null = null;
  // the map whose paint has been loaded for Paint Mode
  private paintLoaded = "";
  // the object brush's stroke under way ( "starting": the pieces still coming into the map )
  // ( starting: where the brush went while the picked pieces' meshes come in, and whether it's been let go )
  // ( Scatter's stroke, or the Trees tool's: the picked kind ready first )
  scatterStroke: ScatterStroke | TreeStroke | { starting: [number, number][]; done: boolean } | null = null;

  /**
   * A sculpt stroke under way, or let go and still being laid down.
  **/
  get sculpting() {
    return !!this.stroke || this.laying.length > 0;
  }

  /**
   * This frame's share of the sculpt strokes' waiting dabs ( before the ground goes to the graphics card and is drawn ):
   * the strokes let go first, then the one under way. A stroke let go and done is recorded.
  **/
  workStrokes() {
    const t0   = performance.now();
    const left = () => SCULPT_SHARE - ( performance.now() - t0 );
    while ( this.laying.length ) {
      const s = this.laying[0];
      if ( s.work( Math.max( 0, left() ) ) ) return;
      this.laying.shift();
      if ( s.end() ) useEditor.getState().markDirty();
    }
    if ( this.stroke && left() > 0 ) this.stroke.work( left() );
  }

  /**
   * The sculpt strokes let go, laid down at once and recorded ( before an undo or a new stroke: the steps in order ).
  **/
  settleStrokes() {
    for ( const s of this.laying.splice( 0 ) ) {
      s.work( Infinity );
      if ( s.end() ) useEditor.getState().markDirty();
    }
  }

  /**
   * Its listeners on the view ( and the window: a drag let go outside the view ), and the Ramp brush's line.
  **/
  attach() {
    const dom                   = this.engine.renderer.domElement;
    this.rampLine.renderOrder   = 999;
    this.rampLine.frustumCulled = false;
    this.rampLine.visible       = false;
    this.engine.scene.add( this.rampLine );
    history.settle              = () => {
      this.settleStrokes();
      this.engine.meshPainter.settle();
      settleShapes();
    };
    history.wait                = () => ( shapesBusy() ? new Promise<void>( ( r ) => whenShapesSettled( r ) ) : null );
    dom.addEventListener( "pointerdown",  this.onDown                              );
    dom.addEventListener( "pointermove",  this.onMove                              );
    dom.addEventListener( "pointerenter", () => ( this.engine.mouseInside = true ) );
    dom.addEventListener( "pointerleave", () => {
      this.engine.mouseInside           = false;
      this.engine.placing.ghost.visible = false;
    } );
    window.addEventListener( "pointerup", this.onUp       );
    window.addEventListener( "keydown",   this.mods, true );
    window.addEventListener( "keyup",     this.mods, true );
    // ( before the camera's zoom: an Edit Mode tool under way takes the wheel )
    dom.addEventListener( "wheel", this.onWheel, { capture: true, passive: false } );
  }

  detach() {
    this.settleStrokes();
    history.settle = () => {};
    history.wait   = () => null;
    window.removeEventListener( "pointerup", this.onUp       );
    window.removeEventListener( "keydown",   this.mods, true );
    window.removeEventListener( "keyup",     this.mods, true );
  }

  /**
   * Shift / Ctrl pressed or let go mid-drag: the drag worked out again ( finer, snapping ).
  **/
  private mods = ( e: KeyboardEvent ) => {
    if ( e.key !== "Shift" && e.key !== "Control" ) return;
    const { blGizmo, modelEd, mouse } = this.engine;
    if ( blGizmo.dragging ) blGizmo.move( mouse.x, mouse.y, { ctrl: e.ctrlKey, shift: e.shiftKey } );
    if ( this.engine.editing === modelEd ) modelEd.modsChanged( e );
  };

  /**
   * The wheel during Edit Mode's G / R / S ( the proportional radius ), Loop Cut ( cuts ), Bevel ( segments ) or Spin
   * ( steps ): theirs, not the camera's.
  **/
  private onWheel = ( e: WheelEvent ) => {
    const { modelEd } = this.engine;
    if ( this.engine.editing !== modelEd || !modelEd.wheel( e ) ) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  onDown = ( e: PointerEvent ) => {
    const p = this.engine.local( e );
    this.engine.mouse.copy( p );
    if ( this.sizeDrag ) {
      // left click keeps the new size, right click puts it back
      if ( e.button === 2 ) this.endSizeDrag( false );
      else this.endSizeDrag( true );
      e.preventDefault();
      return;
    }
    if ( this.engine.controls.riderMode ) return;
    if ( e.button === 2 ) this.rightDown = { x: p.x, y: p.y, t: performance.now() };
    // Shift+right-click in the Assets workspace: the 3D cursor put down there
    if ( e.button === 2 && e.shiftKey && this.engine.stage.shown ) {
      const at = this.engine.pointAt( p.x, p.y );
      if ( at ) useEditor.setState( { cursor3d: toUnity( at ) } );
      return;
    }
    // Design's Select Box and Cursor, over whatever mode it is: a click picks ( Shift adds or takes, Ctrl takes ), a drag
    // from nothing boxes; the 3D cursor put down where it's clicked
    const pick = useEditor.getState().designPick;
    if ( e.button === 0 && pick && !this.engine.stage.shown && !this.engine.controls.flying && !this.engine.blGizmo.dragging ) {
      const st = useEditor.getState();
      if ( pick === "cursor" ) {
        const at = this.engine.pointAt( p.x, p.y );
        if ( at ) useEditor.setState( { cursor3d: toUnity( at ), cursorDown: true } );
        return;
      }
      const extend = e.shiftKey || st.selectOp === "extend", subtract = e.ctrlKey || st.selectOp === "subtract";
      // what's picked shows its handles, and they're still there to take hold of: a trail's points, a shape's, a ski
      // line's, a lift's or a fence's ( as with their own tools )
      const grab = ( down: () => boolean | undefined ) => {
        if ( !down() ) return false;
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return true;
      };
      if ( this.engine.trailTool.hints.markUnder( p.x, p.y ) && grab( () => this.engine.trailTool.mouse.down( p.x, p.y, e ) ) ) return;
      if ( this.engine.shapeTool?.handleUnder( p.x, p.y ) && grab( () => this.engine.shapeTool?.down( p.x, p.y, e ) ) ) return;
      if ( this.engine.skiLineTool?.markUnder( p.x, p.y ) && grab( () => this.engine.skiLineTool?.down( p.x, p.y, e ) ) ) return;
      if ( st.tool === "select" && this.engine.liftTool.markUnder( p.x, p.y, e.ctrlKey ) && grab( () => this.engine.liftTool.down( p.x, p.y, e ) ) ) return;
      if ( st.tool === "select" && this.engine.fenceTool.markUnder( p.x, p.y, e.ctrlKey ) && grab( () => this.engine.fenceTool.down( p.x, p.y, e ) ) ) return;
      // a piece; else in Terrain Mode a trail under the mouse ( with the Trails tool out ) or a shape's ground
      const sel    = this.engine.pickObject( p.x, p.y ) ?? this.terrainThingAt( p.x, p.y );
      if ( !sel ) {
        this.objBox = { x0: p.x, y0: p.y, extend, subtract };
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
      const had = st.selection.some( ( s ) => s.uid === sel.uid ), rest = st.selection.filter( ( s ) => s.uid !== sel.uid );
      st.setSelection( subtract ? rest : extend ? ( had && e.shiftKey ? rest : [...rest, sel] ) : [sel] );
      return;
    }
    // an Edit Mode operator under way ( G, E, I, Loop Cut… ): a right click is its ( cancel, or keep a slide ), not the
    // camera's fly ( which took the press first )
    if ( e.button === 2 && this.engine.editing?.modal && this.engine.editing.down( e, p.x, p.y ) ) {
      this.engine.controls.letGo();
      this.rightDown = null;
      e.stopImmediatePropagation();
      return;
    }
    // G / R / S under way: a click keeps it, a right click puts things back
    if ( this.engine.blGizmo.dragging && ( e.button === 0 || e.button === 2 ) ) {
      if ( e.button === 0 ) this.engine.blGizmo.up();
      else this.engine.blGizmo.cancel();
      this.rightDown = null;
      e.stopImmediatePropagation();
      return;
    }
    // a gizmo handle under the mouse takes it ( the gizmo's own listener has started its drag )
    // ( Blender's gizmo, in the Assets workspace )
    // ( the Trails tool: a press on a point moves the point along the snow, the gizmo on it being for its arrows )
    // ( a lift's handles too: its stations and masts, over the gizmo on its base; the pieces themselves after it )
    if ( e.button === 0 && !( useEditor.getState().tool === "trail" && this.engine.trailTool.hints.markUnder( p.x, p.y ) ) && !this.engine.liftTool.markUnder( p.x, p.y, e.ctrlKey ) && !this.engine.fenceTool.markUnder( p.x, p.y, e.ctrlKey ) && !this.engine.shapeTool?.markUnder( p.x, p.y ) && !this.engine.skiLineTool?.markUnder( p.x, p.y ) && this.engine.blGizmo.down( p.x, p.y ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    // the Assets workspace's tools: the 3D cursor put down, a cube added, an editing tool's drag on the selection
    const st0 = useEditor.getState();
    if ( e.button === 0 && st0.tool === "model" && this.engine.stage.shown && !this.engine.controls.flying ) {
      if ( st0.modelTool === "cursor" || st0.modelTool === "add" ) {
        const at = this.engine.pointAt( p.x, p.y );
        if ( at ) {
          if ( st0.modelTool === "cursor" ) useEditor.setState( { cursor3d: toUnity( at ) } );
          else this.engine.placing.addCubeAt( at );
        }
        return;
      }
      if ( this.engine.editing === this.engine.modelEd && this.engine.modelEd.toolbar.toolDown( st0.modelTool, p.x, p.y ) ) {
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
    }
    // Edit Mode takes the mouse ( Alt+click selects loops there )
    if ( useEditor.getState().tool === "model" && this.engine.editing && !this.engine.controls.flying ) {
      if ( this.engine.editing.down( e, p.x, p.y ) ) {
        if ( e.button === 0 ) this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
    }
    if ( e.button !== 0 || e.altKey ) return;
    const st = useEditor.getState();
    // Texture Paint: a stroke on the selected modelled piece ( off it, a click selects as usual )
    if ( st.tool === "material" && st.materialMode === "paint" ) {
      this.strokePressure = this.pressureOf( e );
      if ( this.engine.meshPainter.down( p.x, p.y, this.strokePressure, e.ctrlKey ) ) {
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
    }
    // the Trails tool: points, handles, runs, and new points on the ground
    if ( st.tool === "trail" && !this.engine.controls.flying && this.engine.trailTool.mouse.down( p.x, p.y, e ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    // a picked lift's handles and pieces, dragged on their own; Ctrl+click on the ground puts a mast there
    if ( st.tool === "select" && !this.engine.controls.flying && this.engine.liftTool.down( p.x, p.y, e ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    // a picked fence's points, dragged over the ground; a point put down while drawing it, or with Ctrl
    if ( st.tool === "select" && !this.engine.controls.flying && this.engine.fenceTool.down( p.x, p.y, e ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    // the Ski Line tool: its points and features, and the ground
    if ( this.engine.skiLineTool?.down( p.x, p.y, e ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    // shape handles ( when a shape is selected ) and the Shapes tool
    if ( st.tool !== "sculpt" && this.engine.shapeTool?.down( p.x, p.y, e ) ) {
      this.engine.renderer.domElement.setPointerCapture( e.pointerId );
      return;
    }
    const hit = this.engine.pickTerrain( p.x, p.y );
    switch ( st.tool ) {
      case "collider": {
        if ( e.button === 0 && this.engine.colliderTool.down( p.x, p.y, e ) ) this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
      case "model":
      case "material":
      case "select": {
        if ( st.railEdit ) {
          const i = this.engine.railTool.hit( this.engine.ray( p.x, p.y ) );
          if ( i !== null ) return void useEditor.setState( { railEdit: { ...st.railEdit, point: i, collider: null } } );
          const on = this.engine.pickObject( p.x, p.y );
          if ( e.ctrlKey && on?.uid === st.railEdit.uid ) return void this.engine.rails.addPointAt( p.x, p.y );
          // one of its colliders: that picked ( the gizmo then on it )
          const c = this.engine.railTool.colliderHit( this.engine.ray( p.x, p.y ) );
          if ( c !== null ) return void useEditor.setState( { railEdit: { ...st.railEdit, point: null, collider: c } } );
          // on the piece ( not a point ): nothing picked; off it: a click as any other ( deselects, or picks what's
          // there ), which ends editing
          if ( on?.uid === st.railEdit.uid ) return void useEditor.setState( { railEdit: { ...st.railEdit, point: null, collider: null } } );
        }
        const sel = this.engine.pickObject( p.x, p.y );
        // the Assets workspace: Blender's Select Box ( a drag from nothing boxes pieces; the header's mode adds or takes )
        if ( this.engine.stage.shown ) {
          const extend = e.shiftKey || st.selectOp === "extend", subtract = e.ctrlKey || st.selectOp === "subtract";
          if ( !sel ) {
            this.objBox = { x0: p.x, y0: p.y, extend, subtract };
            this.engine.renderer.domElement.setPointerCapture( e.pointerId );
            return;
          }
          const has = st.selection.some( ( s ) => s.uid === sel.uid );
          if ( subtract ) return st.setSelection( st.selection.filter( ( s ) => s.uid !== sel.uid ) );
          if ( extend   ) return st.setSelection( has ? [...st.selection.filter( ( s ) => s.uid !== sel.uid ), sel] : [...st.selection, sel] );
          return st.setSelection( [sel] );
        }
        if ( !sel ) return st.setSelection( e.shiftKey ? st.selection : [] );
        // ( a lift: the gizmo starts on the piece clicked; a repeat: on its point nearest the click )
        if ( sel.kind === "object" && !e.shiftKey ) this.engine.liftTool.pickAt( sel.uid, p.x, p.y );
        if ( sel.kind === "custom" && !e.shiftKey ) this.engine.fenceTool.pickAt( sel.uid, p.x, p.y );
        if ( e.shiftKey ) {
          const has = st.selection.some( ( s ) => s.uid === sel.uid );
          st.setSelection( has ? st.selection.filter( ( s ) => s.uid !== sel.uid ) : [...st.selection, sel] );
        } else st.setSelection( [sel] );
        return;
      }
      case "paint": {
        if ( !hit ) return;
        const u             = toUnity( hit );
        this.paintStroke    = new PaintStroke( st.paint, e.ctrlKey );
        this.strokePressure = this.pressureOf( e );
        // Shift+click: a straight line on from where the last stroke ended
        if ( e.shiftKey && this.lastPaintAt ) void this.paintStroke.move( this.lastPaintAt[0], this.lastPaintAt[1] );
        void this.paintStroke.move( u[0], u[2] );
        this.lastPaintAt = [u[0], u[2]];
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
      case "sculpt": {
        if ( !hit ) return;
        const u  = toUnity( hit );
        const sc = st.sculpt;
        // Ctrl+click picks a height for Flatten
        if ( e.ctrlKey && sc.brush === "flatten" ) {
          st.setBrush( { targetHeight: Math.round( u[1] * 100 ) / 100, flattenTarget: "exact" } );
          st.toast( `Flatten to ${u[1].toFixed( 2 )} m (picked)`, "info" );
          return;
        }
        this.strokePressure = this.pressureOf( e );
        // ( the last stroke finished first: this one starts from the ground it left )
        this.settleStrokes();
        this.stroke         = new BrushStroke( terrain, sc, [u[0], u[2]], { invert: e.ctrlKey, smooth: e.shiftKey } );
        this.stroke.paced   = true;
        this.stroke.move( { x: u[0], z: u[2], pressure: this.strokePressure } );
        this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        return;
      }
      case "place": {
        if ( hit && st.placeEntry ) {
          const pl = this.engine.placing.libraryPlacement( hit );
          this.engine.placing.onPlaceEntry?.( st.placeEntry, pl.pos, pl.rot );
        }
        else if ( hit && st.placeId ) this.engine.placing.placeObject( st.placeId, hit );
        return;
      }
      case "spawn": {
        if ( hit ) this.engine.placing.placeSpawn( hit );
        return;
      }
      case "trees": {
        if ( !hit ) return;
        const u       = toUnity( hit ), erase = e.shiftKey ? "all" as const : e.ctrlKey ? "kind" as const : null;
        const kind    = treeKinds().find( ( k ) => k.key === st.trees.kind ) ?? null;
        if ( !erase && !kind ) return useEditor.getState().toast( "Pick a tree in Properties, or click one in the asset browser", "info" );
        const pending = { starting: [[u[0], u[2]]] as [number, number][], done: false };
        this.scatterStroke = pending;
        try {
          this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        } catch {
          // ( a pointer that's gone: the stroke works without )
        }
        void ( erase || !kind ? Promise.resolve( null ) : treeMaker( kind, () => this.engine.customR.reloadLibrary() ) ).then( ( make ) => {
          if ( !erase && !make ) {
            if ( this.scatterStroke === pending ) this.scatterStroke = null;
            return useEditor.getState().toast( "That tree couldn't be brought in", "error" );
          }
          const stroke = new TreeStroke( kind, make, erase );
          for ( const [x, z] of pending.starting ) stroke.dab( x, z );
          if ( pending.done ) stroke.end();
          else if ( this.scatterStroke === pending ) this.scatterStroke = stroke;
        } ).catch( ( err ) => {
          if ( this.scatterStroke === pending ) this.scatterStroke = null;
          useEditor.getState().toast( `Couldn't bring the tree in: ${err}`, "error" );
        } );
        return;
      }
      case "scatter": {
        if ( !hit ) return;
        const u            = toUnity( hit ), erase = e.ctrlKey;
        // ( the picked pieces' meshes come into the map first: the stroke starts once they're here, catching up with
        // where the brush went meanwhile )
        const pending      = { starting: [[u[0], u[2]]] as [number, number][], done: false };
        this.scatterStroke = pending;
        try {
          this.engine.renderer.domElement.setPointerCapture( e.pointerId );
        } catch {
          // ( a pointer that's gone: the stroke works without )
        }
        void scatterTemplates( () => this.engine.customR.reloadLibrary() ).then( ( t ) => {
          if ( !t.length ) {
            if ( this.scatterStroke === pending ) this.scatterStroke = null;
            return useEditor.getState().toast( "No pieces picked", "info" );
          }
          const stroke = new ScatterStroke( t, erase );
          for ( const [x, z] of pending.starting ) stroke.dab( x, z );
          if ( pending.done ) stroke.end();
          else if ( this.scatterStroke === pending ) this.scatterStroke = stroke;
        } ).catch( ( err ) => {
          if ( this.scatterStroke === pending ) this.scatterStroke = null;
          console.error( "scatter: the pieces didn't come in", err );
          useEditor.getState().toast( `Couldn't bring the pieces in: ${err}`, "error" );
        } );
        return;
      }
    }
  };

  /**
   * The Terrain Mode thing under a screen point, for Design's Select Box: a trail's run ( the Trails tool out, its
   * ribbons drawn ), else the topmost shape whose ground it is.
  **/
  private terrainThingAt( x: number, y: number ): Selection | null {
    const st = useEditor.getState();
    if ( st.tool === "trail" && this.engine.trailTool.ribbons.visible ) {
      const hit = this.engine.ray( x, y ).intersectObjects( this.engine.trailTool.ribbons.children, true ).find( ( h ) => h.object.userData.pickRun );
      if ( hit ) return { kind: "trailRun", uid: hit.object.userData.pickRun as string };
    }
    if ( st.tool === "sculpt" ) return null;
    const p = this.engine.pickTerrain( x, y );
    if ( !p ) return null;
    const [ux, , uz] = toUnity( p );
    const ground     = ( gx: number, gz: number ) => terrain.heightAt( gx, gz );
    const s          = [...st.shapes].reverse().find( ( q ) => !st.hiddenInView[q.uid] && ( shapeAt( q, ux, uz, ground )?.blend ?? 0 ) > 0 );
    return s ? { kind: "shape", uid: s.uid } : null;
  }

  onMove = ( e: PointerEvent ) => {
    const p = this.engine.local( e );
    this.engine.mouse.copy( p );
    if ( this.sizeDrag ) return this.moveSizeDrag( p.x );
    if ( this.engine.controls.riderMode ) return;
    if ( this.engine.controls.flying ) return;
    if ( this.engine.meshPainter.painting ) {
      this.strokePressure = this.pressureOf( e );
      this.engine.meshPainter.move( p.x, p.y, this.strokePressure );
      return;
    }
    if ( this.engine.blGizmo.dragging ) return this.engine.blGizmo.move( p.x, p.y, { ctrl: e.ctrlKey, shift: e.shiftKey } );
    if ( this.objBox ) {
      const b = this.objBox;
      window.dispatchEvent( new CustomEvent( "model-box", { detail: [Math.min( b.x0, p.x ), Math.min( b.y0, p.y ), Math.max( b.x0, p.x ), Math.max( b.y0, p.y )] } ) );
      return;
    }
    if ( !e.buttons ) this.engine.blGizmo.hoverAt( p.x, p.y );
    // Loop Cut and Knife stay armed while they're the tool
    if ( !e.buttons && this.engine.editing === this.engine.modelEd && this.engine.modelEd.uid ) this.engine.modelEd.toolbar.armTool( useEditor.getState().modelTool );
    if ( this.engine.editing?.move( e, p.x, p.y ) ) {
      window.dispatchEvent( new CustomEvent( "model-box", { detail: this.engine.editing.boxRect } ) );
      return;
    }
    if ( this.engine.skiLineTool?.dragging ) {
      this.engine.skiLineTool.move( p.x, p.y );
      return;
    }
    if ( this.engine.shapeTool?.dragging ) {
      this.engine.shapeTool.move( p.x, p.y );
      return;
    }
    if ( this.engine.trailTool?.mouse.dragging ) {
      this.engine.trailTool.mouse.move( p.x, p.y );
      return;
    }
    if ( this.engine.liftTool?.dragging ) {
      this.engine.liftTool.move( p.x, p.y );
      return;
    }
    if ( this.engine.fenceTool?.dragging ) {
      this.engine.fenceTool.move( p.x, p.y );
      return;
    }
    if ( this.engine.colliderTool.dragging ) return this.engine.colliderTool.move( p.x, p.y );
    if ( !e.buttons && useEditor.getState().tool === "collider" ) this.engine.colliderTool.hover( p.x, p.y );
    if ( !e.buttons ) this.engine.trailTool?.hints.hover( p.x, p.y, e.ctrlKey );
    const st                = useEditor.getState();
    const hit               = this.engine.pickTerrain( p.x, p.y );
    this.engine.cursorWorld = hit;
    if ( !e.buttons ) this.engine.shapeTool?.hover( hit );
    if ( this.scatterStroke && hit ) {
      const u = toUnity( hit );
      if ( "dab" in this.scatterStroke ) this.scatterStroke.dab( u[0], u[2] );
      else this.scatterStroke.starting.push( [u[0], u[2]] );
    }

    // ( what's being placed shown under the mouse: not while Select Box or Cursor is the tool )
    const placing = st.tool === "place" && !st.designPick;
    if ( this.engine.placing.libGhost ) {
      this.engine.placing.libGhost.visible = placing && !!hit;
      if ( hit ) {
        const pl = this.engine.placing.libraryPlacement( hit );
        this.engine.placing.libGhost.position.copy( pl.p );
        this.engine.placing.libGhost.quaternion.copy( pl.q );
      }
    }
    if ( placing && st.placeId && !st.placeEntry && hit ) {
      this.engine.placing.ghost.visible = true;
      this.engine.placing.ghost.position.copy( hit );
      this.engine.placing.ghost.quaternion.copy( this.engine.placing.placementRotation( hit ) );
      const sc = st.defaultPlaceholderScale;
      this.engine.placing.ghost.scale.setScalar( sc );
    } else this.engine.placing.ghost.visible = false;

    if ( this.paintStroke && hit ) {
      this.strokePressure = this.pressureOf( e );
      const u             = toUnity( hit );
      void this.paintStroke.move( u[0], u[2] );
      this.lastPaintAt = [u[0], u[2]];
    }
    if ( this.stroke ) {
      this.strokePressure = this.pressureOf( e );
      if ( hit ) {
        const u = toUnity( hit );
        this.stroke.move( { x: u[0], z: u[2], pressure: this.strokePressure } );
      }
      const line = this.stroke.line;
      if ( line ) {
        const at = ( [x, z]: [number, number] ) => toThree( [x, terrain.heightAt( x, z ) + 0.3, z] );
        this.rampLine.geometry.setFromPoints( [at( line[0] ), at( line[1] )] );
        this.rampLine.visible = true;
      }
    }
  };

  /**
   * Pen pressure ( 0..1 ); 1 for a mouse.
  **/
  private pressureOf( e: PointerEvent ) {
    return e.pointerType === "pen" ? Math.max( 0.05, e.pressure || 0.5 ) : 1;
  }

  /**
   * Metres one screen pixel covers at a point ( for dragging things by mouse distance ).
  **/
  private metresPerPixel( at: THREE.Vector3 ) {
    const d = this.engine.camera.position.distanceTo( at );
    return ( 2 * d * Math.tan( ( this.engine.camera.fov * Math.PI ) / 360 ) ) / Math.max( 1, this.engine.host.clientHeight );
  }

  /**
   * Puts the brush outline ( drawn by the terrain shader ) where the brush is: every symmetric copy, the right
   * shape and size, and the Clone brush's source. Runs every frame, so it follows setting changes live.
  **/
  updateBrushLook() {
    const st                = useEditor.getState();
    const sc                = st.sculpt, b = sc.brushes[sc.brush];
    const painting          = st.tool === "paint", scattering = st.tool === "scatter" || st.tool === "trees";
    const show              = ( st.tool === "sculpt" || painting || scattering ) && !st.designPick && ( !!this.stroke || !!this.paintStroke || ( this.engine.mouseInside && !!this.engine.cursorWorld ) ) && !this.engine.controls.riderMode && !this.engine.controls.flying;
    snowLook.showFlow.value = painting && st.paint.tool === "flow" ? 1 : 0;
    // ( every chunk's paint loaded on entering Paint Mode, not under the first dab: a 4096² mask held a stroke 0.4 s;
    // and its texture made, filled over a few frames, ready for that dab )
    const paintKey          = painting ? `${st.projectDir}|${terrain.chunks.map( ( c ) => c.key ).join( "," )}` : "";
    if ( paintKey && paintKey !== this.paintLoaded ) {
      this.paintLoaded = paintKey;
      for ( const c of terrain.chunks ) void ensureLayer( c ).then( () => this.engine.terrainR.paintChanged( c.key ) );
    }
    const grip = painting && st.paint.tool === "grip" ? 1 : 0;
    if ( grip !== snowLook.showGrip.value ) {
      snowLook.showGrip.value = grip;
      if ( grip ) void Promise.all( terrain.chunks.map( ( c ) => ensureLayer( c ) ) ).then( () => this.engine.terrainR.refreshGrip() );
    }
    // the sculpt brush's size and strength by the mouse ( drawn in the view: render/brushLabel.ts )
    const at = st.tool === "sculpt" && st.cameraMode !== "rider" && this.engine.cursorOnTerrain() ? this.engine.cursorWorld : null;
    this.engine.brushLabel.show( at, `${sc.radius < 10 ? sc.radius.toFixed( 1 ) : Math.round( sc.radius )} m`, ` · ${Math.round( b.strength * 100 )}%`, this.engine.camera, this.engine.viewH );
    brushLook.visible.value  = show ? 1 : 0;
    brushLook.showMask.value = sc.showMask ? 1 : 0;
    if ( !show ) return;
    let x: number, z: number, r = painting ? st.paint.radius : st.tool === "trees" ? st.trees.size / 2 : scattering ? st.scatter.radius : sc.radius;
    if ( this.stroke ) {
      [x, z] = this.stroke.brushPoint;
      r      = this.stroke.radius;
    } else {
      // ( a paint stroke goes on with the cursor off the ground: the outline stays where it was )
      if ( !this.engine.cursorWorld ) return;
      const u = toUnity( this.engine.cursorWorld );
      x       = u[0];
      z       = u[2];
    }
    // the same symmetric copies the stroke paints
    const pts: [number, number][] = [[x, z]];
    const sym                     = sc.symmetry;
    if ( !painting && !scattering && ( sym.x || sym.z || sym.radial > 1 ) ) {
      const bb       = terrain.bounds();
      const [px, pz] = sym.pivot ?? [( bb.x0 + bb.x1 ) / 2, ( bb.z0 + bb.z1 ) / 2];
      if ( sym.x ) pts.push( ...pts.map( ( [a, c] ): [number, number] => [2 * px - a, c] ) );
      if ( sym.z ) pts.push( ...pts.map( ( [a, c] ): [number, number] => [a, 2 * pz - c] ) );
      const n = Math.max( 1, Math.round( sym.radial ) );
      for ( let k = 1; k < n && pts.length < 4; k++ ) {
        const a = ( k * 2 * Math.PI ) / n;
        pts.push( [px + ( x - px ) * Math.cos( a ) - ( z - pz ) * Math.sin( a ), pz + ( x - px ) * Math.sin( a ) + ( z - pz ) * Math.cos( a )] );
      }
    }
    brushLook.count.value = Math.min( 4, pts.length );
    pts.slice( 0, 4 ).forEach( ( [a, c], k ) => brushLook.centers[k].value.set( a, -c ) );
    brushLook.radius.value    = r;
    brushLook.hard.value      = scattering ? 1 : painting ? st.paint.hardness : b.falloff === "custom" || b.falloff === "constant" ? 1 : Math.min( 1, Math.max( 0, b.hardness ) );
    brushLook.roundness.value = painting || scattering ? 1 : b.roundness;
    brushLook.angle.value     = painting || scattering ? 0 : -( b.rotation * Math.PI ) / 180;
  }

  /**
   * The brush out ( Sculpt's, Paint's or Scatter's ): its size or strength, read and set within its range; null when
   * there's none ( Scatter has no strength ).
  **/
  brushValue( what: "radius" | "strength" ): { get: () => number; set: ( v: number ) => void } | null {
    const st = useEditor.getState(), clamp = ( v: number, lo: number, hi: number ) => Math.min( hi, Math.max( lo, v ) );
    if ( st.tool === "sculpt" )
      return what === "radius"
        ? { get: () => useEditor.getState().sculpt.radius, set: ( v ) => useEditor.getState().setSculpt( { radius: clamp( v, 0.25, 500 ) } ) }
        : { get: () => { const s = useEditor.getState().sculpt; return s.brushes[s.brush].strength; }, set: ( v ) => useEditor.getState().setBrush( { strength: clamp( v, 0.005, 1 ) } ) };
    if ( st.tool === "paint" )
      return what === "radius"
        ? { get: () => useEditor.getState().paint.radius, set: ( v ) => useEditor.getState().setPaint( { radius: clamp( v, 0.25, 500 ) } ) }
        : { get: () => useEditor.getState().paint.strength, set: ( v ) => useEditor.getState().setPaint( { strength: clamp( v, 0.005, 1 ) } ) };
    if ( st.tool === "trees" && what === "radius" )
      return { get: () => useEditor.getState().trees.size / 2, set: ( v ) => useEditor.setState( { trees: { ...useEditor.getState().trees, size: clamp( v * 2, 1, 200 ) } } ) };
    if ( st.tool === "scatter" && what === "radius" )
      return { get: () => useEditor.getState().scatter.radius, set: ( v ) => useEditor.setState( { scatter: { ...useEditor.getState().scatter, radius: clamp( v, 0.5, 200 ) } } ) };
    return null;
  }

  /**
   * F / Shift+F: move the mouse to resize the brush ( or change its strength ), click to keep, Esc to cancel.
  **/
  startSizeDrag( what: "radius" | "strength" ) {
    const b = this.brushValue( what );
    if ( !b ) return;
    const at      = this.engine.cursorWorld;
    this.sizeDrag = { what, x0: this.engine.mouse.x, v0: b.get(), perPx: what === "radius" ? ( at ? this.metresPerPixel( at ) : 0.1 ) : 1 / 300 };
    useEditor.getState().toast( `${what === "radius" ? "Brush size" : "Strength"}: move the mouse, click to keep, Esc to cancel`, "info" );
  }

  private moveSizeDrag( x: number ) {
    const d = this.sizeDrag!;
    this.brushValue( d.what )?.set( d.v0 + ( x - d.x0 ) * d.perPx );
  }

  endSizeDrag( keep: boolean ) {
    const d = this.sizeDrag;
    if ( !d ) return;
    this.sizeDrag = null;
    if ( !keep ) this.brushValue( d.what )?.set( d.v0 );
  }

  onUp = ( e: PointerEvent ) => {
    if ( e.button === 0 && this.engine.meshPainter.painting ) return this.engine.meshPainter.up();
    if ( e.button === 0 && this.engine.colliderTool.dragging ) return this.engine.colliderTool.up();
    if ( e.button === 0 && this.engine.blGizmo.up() ) return;
    if ( e.button === 0 && this.objBox ) {
      const b     = this.objBox, p = this.engine.local( e );
      this.objBox = null;
      window.dispatchEvent( new CustomEvent( "model-box", { detail: null } ) );
      const st = useEditor.getState();
      if ( Math.hypot( p.x - b.x0, p.y - b.y0 ) < 4 ) return void ( !b.extend && !b.subtract && st.setSelection( [] ) );
      const [x0, y0, x1, y1] = [Math.min( b.x0, p.x ), Math.min( b.y0, p.y ), Math.max( b.x0, p.x ), Math.max( b.y0, p.y )];
      const r                = this.engine.host.getBoundingClientRect();
      // a thing is in the box when any corner of its bounds is
      const inBox            = ( g: THREE.Object3D | null | undefined ) => {
        if ( !g ) return false;
        const box = new THREE.Box3().setFromObject( g );
        if ( box.isEmpty() ) return false;
        for ( let k = 0; k < 8; k++ ) {
          const v  = new THREE.Vector3( k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z ).project( this.engine.camera );
          const sx = ( v.x * 0.5 + 0.5 ) * r.width, sy = ( -v.y * 0.5 + 0.5 ) * r.height;
          if ( v.z <= 1 && sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1 ) return true;
        }
        return false;
      };
      const free  = ( uid: string ) => !st.locked[uid] && !st.hiddenInView[uid];
      const piece = ( uid: string ) => {
        const g = this.engine.customR.objectGroup( uid );
        return g?.children.length ? g : null;
      };
      const at    = ( u: V3 ) => {
        const v = toThree( u ).project( this.engine.camera ), sx = ( v.x * 0.5 + 0.5 ) * r.width, sy = ( -v.y * 0.5 + 0.5 ) * r.height;
        return v.z <= 1 && sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1;
      };
      const hit: Selection[] = st.customObjects.filter( ( o ) => free( o.uid ) && inBox( piece( o.uid ) ) ).map( ( o ) => ( { kind: "custom" as const, uid: o.uid } ) );
      // ( Design's Select Box: the map's features and spawns too, and the trails' points in Terrain Mode )
      if ( !this.engine.stage.shown ) {
        for ( const o of st.objects ) if ( free( o.uid ) && ( inBox( this.engine.objectsR.objects.get( o.uid ) ) || at( o.position ) ) ) hit.push( { kind: "object", uid: o.uid } );
        for ( const s of st.spawns ) if ( free( s.uid ) && at( s.position ) ) hit.push( { kind: "spawn", uid: s.uid } );
        if ( st.tool === "trail" || st.tool === "shape" || st.tool === "sculpt" ) for ( const n of st.trails.nodes ) if ( at( n.p ) ) hit.push( { kind: "trailNode", uid: n.id } );
      }
      const ids = new Set( hit.map( ( h ) => h.uid ) );
      st.setSelection( b.subtract ? st.selection.filter( ( s ) => !ids.has( s.uid ) ) : b.extend ? [...st.selection.filter( ( s ) => !ids.has( s.uid ) ), ...hit] : hit );
      return;
    }
    const ed = this.engine.editing;
    if ( ed ) {
      const p = this.engine.local( e );
      if ( ed.up( e, p.x, p.y ) ) {
        window.dispatchEvent( new CustomEvent( "model-box", { detail: null } ) );
        return;
      }
      // a right-click ( not a drag to fly ): the context menu
      const r = this.rightDown;
      if ( e.button === 2 && r && Math.hypot( p.x - r.x, p.y - r.y ) < 5 && performance.now() - r.t < 400 && !ed.modal ) ed.contextMenu();
    }
    // the Assets workspace's Object Mode: a right-click is its Object menu
    if ( e.button === 2 && !ed && this.engine.stage.shown && useEditor.getState().tool === "model" ) {
      const p = this.engine.local( e ), r = this.rightDown;
      if ( r && Math.hypot( p.x - r.x, p.y - r.y ) < 5 ) this.engine.menus.objectMenu();
    }
    if ( e.button === 0 && this.engine.skiLineTool?.dragging ) return this.engine.skiLineTool.up();
    if ( e.button === 0 && this.engine.shapeTool?.dragging ) return this.engine.shapeTool.up();
    if ( e.button === 0 && this.engine.trailTool?.mouse.dragging ) return this.engine.trailTool.mouse.up();
    if ( e.button === 0 && this.engine.liftTool?.dragging ) return this.engine.liftTool.up();
    if ( e.button === 0 && this.engine.fenceTool?.dragging ) return this.engine.fenceTool.up();
    if ( e.button === 0 && this.scatterStroke ) {
      const s            = this.scatterStroke;
      this.scatterStroke = null;
      if ( "end" in s ) s.end();
      else s.done = true;
      return;
    }
    if ( e.button === 0 && this.paintStroke ) {
      const s          = this.paintStroke;
      this.paintStroke = null;
      void s.end();
      return;
    }
    if ( e.button !== 0 || !this.stroke ) return;
    // ( its last dabs laid down over the next frames, then it's recorded )
    this.laying.push( this.stroke );
    this.stroke           = null;
    this.rampLine.visible = false;
  };
}
