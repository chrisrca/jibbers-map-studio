import { useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { type CustomObjectEntry, customName } from "../../core/types";
import { BlIcon } from "../blender/BlIcon";
import { useEditor, workspaceOf, type Collection, type Selection } from "../../map/store";
import { TREES_COLLECTION } from "../../map/trees";
import { objectIsTree, pieceIsTree } from "../../map/treeRules";
import { kindKeyOf, treeKinds } from "../../viewport/tools/treeBrush";
import { PLACEHOLDER_COLORS } from "../../viewport/render/objectsRenderer";
import { Icon, type IconName } from "../widgets/icons";
import { getEngine } from "../Viewport";
import { plainText, RichText } from "../widgets/RichText";
import { PopupMenu, type MenuItem } from "../widgets/widgets";

// Collections folded shut ( kept while the app runs ): the map's trees to start with.
const closed = new Set<string>( [TREES_COLLECTION] );

type Item = { sel: Selection; name: string; icon?: IconName; dot?: string; bl?: string };

/**
 * A feature's id as words ( "rail_long" → "Rail Long" ).
**/
const pretty = ( id: string ) => id.replace( /_/g, " " ).replace( /\b\w/g, ( c ) => c.toUpperCase() );
// ( one collator for every comparison: localeCompare with options makes one each time, slow over a map's trees )
const collator = new Intl.Collator( undefined, { numeric: true, sensitivity: "base" } );
const byName   = ( a: { name: string }, b: { name: string } ) => collator.compare( a.name, b.name );

// ( a piece's row: its uid, name and kind; worked out once a piece, not for every piece each time one changes; a tree
// none: trees are listed by kind, as Unity's terrain lists them )
const rows  = new WeakMap<CustomObjectEntry, string>();
const rowOf = ( o: CustomObjectEntry ) => {
  if ( pieceIsTree( o ) ) return "";
  let r = rows.get( o );
  if ( r === undefined ) rows.set( o, ( r = `${o.uid}
${customName( o )}
${o.model?.curve && !o.model.mesh.f.length ? "curve" : "mesh"}` ) );
  return r;
};

/**
 * Everything in the map as Outliner items, named as shown.
**/
function useItems(): Item[] {
  // ( each feature's and piece's uid, name and kind only: one being moved, or a fence or lift being pulled about, doesn't
  // make the list again every frame )
  const objects = useEditor( useShallow( ( s ) => s.objects.filter( ( o ) => !objectIsTree( o ) ).map( ( o ) => {
    const c = o.params?.color;
    return `${o.uid}\n${o.id}\n${c?.type === "String" ? c.value : ""}`;
  } ) ) );
  const spawns  = useEditor( ( s ) => s.spawns        );
  const custom  = useEditor( useShallow( ( s ) => s.customObjects.map( rowOf ) ) );
  const shapes  = useEditor( ( s ) => s.shapes        );
  const labels  = useEditor( ( s ) => s.labels        );
  return useMemo( () => [
    ...spawns.map( ( s ): Item => ( { sel: { kind: "spawn", uid: s.uid }, name: s.name, icon: "spawn" } ) ),
    ...shapes.map( ( s ): Item => ( { sel: { kind: "shape", uid: s.uid }, name: s.name, icon: s.kind === "circle" ? "shapeCircle" : s.kind === "stamp" ? "shapeCopy" : s.kind === "skiline" ? "skiLine" : s.kind === "formation" ? "mountain" : "shapeCurve" } ) ),
    ...objects.map( ( o ): Item => {
      const [uid, id, color] = o.split( "\n" );
      const col              = color ? PLACEHOLDER_COLORS[color] : undefined;
      return { sel: { kind: "object", uid }, name: labels[uid] ?? pretty( id ), dot: col !== undefined ? `#${col.toString( 16 ).padStart( 6, "0" )}` : "#9a9a9a" };
    } ),
    ...custom.filter( Boolean ).map( ( c ): Item => {
      const [uid, name, kind] = c.split( "\n" );
      return { sel: { kind: "custom", uid }, name: labels[uid] || name, icon: "cube", bl: kind === "curve" ? "outliner_ob_curve" : "outliner_ob_mesh" };
    } ),
  ], [objects, spawns, custom, shapes, labels] );
}

const st = useEditor.getState;

/**
 * The map's tree kinds as rows: name, how many, whether they're all hidden. Worked out only when what they come from
 * changes ( the map's objects, what's hidden, names ), not on every change to the editor's state ( the mouse moving ).
**/
function useTreeRows() {
  const [objects, customObjects, hidden, labels, assetLibrary, added] = useEditor( useShallow( ( s ) => [s.objects, s.customObjects, s.hiddenInView, s.labels, s.assetLibrary, s.trees.added] as const ) );
  return useMemo( () => {
    const s     = useEditor.getState();
    const kinds = treeKinds( { ...s, objects, customObjects, labels, assetLibrary, trees: { ...s.trees, added } } );
    const shown = new Set<string>();
    for ( const t of objects ) if ( objectIsTree( t ) && !hidden[t.uid] ) shown.add( kindKeyOf( t ) );
    for ( const t of customObjects ) if ( pieceIsTree( t ) && !hidden[t.uid] ) shown.add( kindKeyOf( t ) );
    return kinds.map( ( k ) => ( { key: k.key, name: k.name, count: k.count, hidden: !shown.has( k.key ) } ) );
  }, [objects, customObjects, hidden, labels, assetLibrary, added] );
}

/**
 * Blender's Outliner: the map's contents in collections the user makes, names and nests. Click selects ( Shift/Ctrl
 * adds ), double-click renames, drag moves things between collections, right-click for more. The active collection
 * ( click one ) is where new things go.
**/
export function Outliner() {
  const items                   = useItems();
  const assets                  = useEditor( ( s ) => workspaceOf( s.tool ) === "assets" );
  const hidden                  = useEditor( ( s ) => s.hiddenInView                     );
  const collections             = useEditor( ( s ) => s.collections                      );
  const membership              = useEditor( ( s ) => s.membership                       );
  const selection               = useEditor( ( s ) => s.selection                        );
  const activeCollection        = useEditor( ( s ) => s.activeCollection                 );
  const locked                  = useEditor( ( s ) => s.locked                           );
  const mapName                 = useEditor( ( s ) => s.map?.name ?? "Map"               );
  const [q,        setQ       ] = useState( "" );
  const [renaming, setRenaming] = useState<string | null>( null );
  const [menu,     setMenu    ] = useState<{ at: DOMRect; items: MenuItem[] } | null>( null );
  const [dropOn,   setDropOn  ] = useState<string | null>( null );
  const [, bump]                = useState( 0 );

  const sel     = new Set( selection.map( ( s ) => s.uid ) );
  const active  = selection[selection.length - 1]?.uid;
  const ids     = new Set( collections.map( ( c ) => c.id ) );
  const home    = ( uid: string ) => ( membership[uid] && ids.has( membership[uid] ) ? membership[uid] : null );
  const ql      = q.trim().toLowerCase();
  const matches = ( it: Item ) => !ql || it.name.toLowerCase().includes( ql );

  // what's in each collection ( and whether anything under it matches the search )
  const childCols  = ( parent: string | null ) => collections.filter( ( c ) => c.parent === parent );
  const childItems = ( parent: string | null ) => items.filter( ( it ) => home( it.sel.uid ) === parent ).sort( byName );
  const countIn    = ( id: string ): number  => childItems( id ).length + childCols( id ).reduce( ( n, c ) => n + countIn( c.id ), 0 );
  const hasMatch   = ( id: string ): boolean => childItems( id ).some( matches ) || childCols( id ).some( ( c ) => hasMatch( c.id ) );

  const click = ( s: Selection, e: React.MouseEvent ) => {
    if ( e.shiftKey || e.ctrlKey ) st().setSelection( sel.has( s.uid ) ? selection.filter( ( x ) => x.uid !== s.uid ) : [...selection, s] );
    else st().setSelection( [s] );
  };
  const itemsUnder = ( id: string ): Selection[] => [...childItems( id ).map( ( i ) => i.sel ), ...childCols( id ).flatMap( ( c ) => itemsUnder( c.id ) )];

  // ---------------------------------------------------------------- dragging rows onto collections
  const drag  = useRef<{ what: { items: string[] } | { collection: string }; x: number; y: number; on: boolean; label: string } | null>( null );
  const ghost = useRef<HTMLDivElement>( null );
  useEffect( () => {
    const move = ( e: PointerEvent ) => {
      const d = drag.current;
      if ( !d ) return;
      if ( !d.on && Math.hypot( e.clientX - d.x, e.clientY - d.y ) < 5 ) return;
      d.on = true;
      document.body.classList.add( "ol-dragging" );
      if ( ghost.current ) {
        ghost.current.style.display   = "block";
        ghost.current.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 10}px)`;
        ghost.current.textContent     = d.label;
      }
      const row = ( document.elementFromPoint( e.clientX, e.clientY ) as HTMLElement | null )?.closest<HTMLElement>( "[data-drop]" );
      setDropOn( row?.dataset.drop ?? null );
    };
    const up = ( e: PointerEvent ) => {
      const d      = drag.current;
      drag.current = null;
      document.body.classList.remove( "ol-dragging" );
      if ( ghost.current ) ghost.current.style.display = "none";
      setDropOn( null );
      if ( !d?.on ) return;
      const row = ( document.elementFromPoint( e.clientX, e.clientY ) as HTMLElement | null )?.closest<HTMLElement>( "[data-drop]" );
      if ( !row ) return;
      const to = row.dataset.drop === "root" ? null : row.dataset.drop!;
      if ( "items" in d.what ) st().moveToCollection( d.what.items, to );
      else if ( d.what.collection !== to ) st().moveCollection( d.what.collection, to );
    };
    window.addEventListener( "pointermove", move );
    window.addEventListener( "pointerup",   up   );
    return () => {
      window.removeEventListener( "pointermove", move );
      window.removeEventListener( "pointerup",   up   );
    };
  }, [] );
  const startItemDrag = ( e: React.PointerEvent, it: Item ) => {
    if ( e.button !== 0 ) return;
    const uids   = sel.has( it.sel.uid ) ? selection.map( ( s ) => s.uid ) : [it.sel.uid];
    drag.current = { what: { items: uids }, x: e.clientX, y: e.clientY, on: false, label: uids.length > 1 ? `${uids.length} items` : it.name };
  };
  const startCollectionDrag = ( e: React.PointerEvent, c: Collection ) => {
    if ( e.button !== 0 ) return;
    drag.current = { what: { collection: c.id }, x: e.clientX, y: e.clientY, on: false, label: c.name };
  };

  // ---------------------------------------------------------------- right-click menus
  const at        = ( e: React.MouseEvent ) => new DOMRect( e.clientX, e.clientY, 0, 0 );
  const moveItems = ( uids: string[] ): MenuItem[] => [
    { label: `Move to ${plainText( mapName )}`, icon: "mountain", run: () => st().moveToCollection( uids, null ) },
    ...collections.map( ( c ) => ( { label: `Move to ${c.name}`, icon: "collection" as IconName, run: () => st().moveToCollection( uids, c.id ) } ) ),
  ];
  const collectionMenu = ( e: React.MouseEvent, c: Collection | null ) => {
    e.preventDefault();
    e.stopPropagation();
    const list: MenuItem[] = [
      { label: "New collection", icon: "plus", run: () => setRenaming( st().newCollection( c?.id ?? null ) ) },
    ];
    if ( c )
      list.push(
        { label: "Rename",              keys:  "Double-click", run: () => setRenaming( c.id ) },
        { label: "Select what's in it", run:   () => st().setSelection( itemsUnder( c.id ) ) },
        { label: "Make active",         title: "New things go into the active collection", run: () => st().setActiveCollection( c.id ) },
        { sep:   true,                  label: "" },
        { label: "Delete collection",   icon:  "trash", title: "What's in it moves up a level", run: () => st().deleteCollection( c.id ) },
      );
    setMenu( { at: at( e ), items: list } );
  };
  const itemMenu = ( e: React.MouseEvent, it: Item ) => {
    e.preventDefault();
    e.stopPropagation();
    if ( !sel.has( it.sel.uid ) ) st().setSelection( [it.sel] );
    const uids = sel.has( it.sel.uid ) ? selection.map( ( s ) => s.uid ) : [it.sel.uid];
    setMenu( {
      at: at( e ),
      items: [
        { label: "Rename",    keys: "Double-click", run: () => setRenaming( it.sel.uid ) },
        { label: "Frame",     keys: "F",            run: () => getEngine()?.nav.frameSelection() },
        { label: "Duplicate", keys: "Shift D",      run: () => st().duplicateSelected() },
        { label: "Copy",      keys: "Ctrl C",       run: () => window.dispatchEvent( new KeyboardEvent( "keydown", { key: "c", ctrlKey: true } ) ) },
        { label: "Delete", icon: "trash", keys: "X", run: () => st().removeSelected() },
        { label: locked[it.sel.uid] ? "Unlock" : "Lock", icon: locked[it.sel.uid] ? "unlock" : "lock", run: () => st().setLocked( uids, !locked[it.sel.uid] ) },
        { sep:   true, label: "" },
        ...moveItems( uids ),
      ],
    } );
  };

  // ---------------------------------------------------------------- rows
  const nameField = ( current: string, done: ( v: string ) => void ) => (
    <input
      className="ol-rename"
      autoFocus
      defaultValue={current}
      onFocus={( e ) => e.target.select()}
      onPointerDown={( e ) => e.stopPropagation()}
      onBlur={( e ) => {
        done( e.target.value );
        setRenaming( null );
      }}
      onKeyDown={( e ) => {
        if ( e.key === "Enter" ) ( e.target as HTMLInputElement ).blur();
        if ( e.key === "Escape" ) setRenaming( null );
        e.stopPropagation();
      }}
    />
  );

  const renderItem = ( it: Item, depth: number ) => (
    <div
      key={it.sel.uid}
      className={`ol-row ${active === it.sel.uid ? "active" : sel.has( it.sel.uid ) ? "sel" : ""}`}
      style={{ ["--indent" as string]: `${depth * 16}px` }}
      onPointerDown={( e ) => startItemDrag( e, it )}
      onClick={( e ) => click( it.sel, e )}
      onDoubleClick={() => setRenaming( it.sel.uid )}
      onContextMenu={( e ) => itemMenu( e, it )}
    >
      <span className="chev" />
      {it.dot ? <span className="dot" style={{ background: it.dot }} /> : <span className="ico">{assets ? <BlIcon name={it.bl ?? "outliner_ob_mesh"} size={14} /> : <Icon name={it.icon!} size={14} />}</span>}
      {renaming === it.sel.uid ? nameField( it.name, ( v ) => v.trim() && v !== it.name && st().renameItem( it.sel, v ) ) : <span className="name">{it.name}</span>}
      {assets && it.bl && <span className="ol-data"><BlIcon name={it.bl === "outliner_ob_curve" ? "outliner_data_curve" : "outliner_data_mesh"} size={14} /></span>}
      {assets && <span className="spacer" />}
      { ( it.sel.kind === "object" || it.sel.kind === "spawn" || it.sel.kind === "custom" ) && (
        <span
          className={`ol-toggle${hidden[it.sel.uid] ? " on" : ""}`}
          title={hidden[it.sel.uid] ? "Show in Viewport (Alt H)" : "Hide in Viewport (H)"}
          onPointerDown={( e ) => e.stopPropagation()}
          onDoubleClick={( e ) => e.stopPropagation()}
          onClick={( e ) => {
            e.stopPropagation();
            // ( the whole selection when the row is in it, as Blender's toggles do )
            st().setHidden( sel.has( it.sel.uid ) ? selection.map( ( s ) => s.uid ) : [it.sel.uid], !hidden[it.sel.uid] );
          }}
        >
          <BlIcon name={hidden[it.sel.uid] ? "hide_on" : "hide_off"} size={14} />
        </span>
      ) }
      { ( !assets || locked[it.sel.uid] ) && <span
        className={`ol-toggle${locked[it.sel.uid] ? " on" : ""}`}
        title={locked[it.sel.uid] ? ( assets ? "Make Selectable" : "Unlock" ) : assets ? "Disable Selection" : "Lock"}
        onPointerDown={( e ) => e.stopPropagation()}
        onDoubleClick={( e ) => e.stopPropagation()}
        onClick={( e ) => {
          e.stopPropagation();
          // ( the whole selection when the row is in it, as Blender's toggles do )
          st().setLocked( sel.has( it.sel.uid ) ? selection.map( ( s ) => s.uid ) : [it.sel.uid], !locked[it.sel.uid] );
        }}
      >
        {assets ? <BlIcon name={locked[it.sel.uid] ? "restrict_select_on" : "restrict_select_off"} size={13} /> : <Icon name={locked[it.sel.uid] ? "lock" : "unlock"} size={13} />}
      </span> }
    </div>
  );

  // the map's trees by kind ( Unity's terrain Trees ): how many of each; its eye hides them all; a click picks it to paint
  const trees = useTreeRows();
  const treeUids = ( key: string ) => {
    const s = st();
    return [...s.objects, ...s.customObjects].filter( ( t ) => ( "id" in t ? objectIsTree( t ) : pieceIsTree( t ) ) && kindKeyOf( t ) === key ).map( ( t ) => t.uid );
  };
  const renderTrees = () => {
    if ( assets || !trees.length ) return null;
    const shut = closed.has( "terrain-trees" ) && !ql;
    const rows = trees.filter( ( k ) => !ql || k.name.toLowerCase().includes( ql ) );
    if ( ql && !rows.length ) return null;
    return (
      <div style={{ display: "contents" }}>
        <div className="ol-row coll" style={{ ["--indent" as string]: "16px" }} title="The map's trees: saved as terrain trees">
          <span
            className="chev"
            onClick={( e ) => {
              e.stopPropagation();
              if ( closed.has( "terrain-trees" ) ) closed.delete( "terrain-trees" );
              else closed.add( "terrain-trees" );
              bump( ( n ) => n + 1 );
            }}
          >
            <Icon name={shut ? "chevronRight" : "chevronDown"} size={12} />
          </span>
          <span className="ico"><Icon name="tree" size={14} /></span>
          <span className="name">Trees</span>
          <span className="count">{trees.reduce( ( n, k ) => n + k.count, 0 )}</span>
        </div>
        { !shut && rows.map( ( k ) => {
          const off = k.hidden;
          return (
            <div
              key={k.key}
              className="ol-row"
              style={{ ["--indent" as string]: "32px" }}
              title="Paint this tree"
              onClick={() => useEditor.setState( { tool: "trees", trees: { ...st().trees, kind: k.key } } )}
            >
              <span className="chev" />
              <span className="ico"><Icon name="tree" size={14} /></span>
              <span className="name">{k.name}</span>
              <span className="count">{k.count}</span>
              <span
                className={`ol-toggle${off ? " on" : ""}`}
                title={off ? "Show in Viewport" : "Hide in Viewport"}
                onClick={( e ) => {
                  e.stopPropagation();
                  st().setHidden( treeUids( k.key ), !off );
                }}
              >
                <BlIcon name={off ? "hide_on" : "hide_off"} size={14} />
              </span>
            </div>
          );
        } ) }
      </div>
    );
  };

  const renderCollection = ( c: Collection, depth: number ): React.ReactNode => {
    if ( ql && !hasMatch( c.id ) ) return null;
    // ( the collection trees were once put in, with nothing else in it: trees are listed by kind now )
    if ( c.id === TREES_COLLECTION && countIn( c.id ) === 0 ) return null;
    const shut = closed.has( c.id ) && !ql;
    return (
      <div key={c.id} style={{ display: "contents" }}>
        <div
          className={`ol-row coll ${activeCollection === c.id ? "coll-active" : ""} ${dropOn === c.id ? "drop" : ""}`}
          data-drop={c.id}
          style={{ ["--indent" as string]: `${depth * 16}px` }}
          onPointerDown={( e ) => startCollectionDrag( e, c )}
          onClick={() => st().setActiveCollection( activeCollection === c.id ? null : c.id )}
          onDoubleClick={() => setRenaming( c.id )}
          onContextMenu={( e ) => collectionMenu( e, c )}
        >
          <span
            className="chev"
            onPointerDown={( e ) => e.stopPropagation()}
            onClick={( e ) => {
              e.stopPropagation();
              if ( closed.has( c.id ) ) closed.delete( c.id );
              else closed.add( c.id );
              bump( ( n ) => n + 1 );
            }}
          >
            <Icon name={shut ? "chevronRight" : "chevronDown"} size={12} />
          </span>
          <span className="ico"><Icon name="collection" size={14} /></span>
          {renaming === c.id ? nameField( c.name, ( v ) => st().renameCollection( c.id, v ) ) : <span className="name">{c.name}</span>}
          <span className="count">{countIn( c.id )}</span>
        </div>
        { !shut && (
          <>
            {childCols( c.id ).map( ( k ) => renderCollection( k, depth + 1 ) )}
            {childItems( c.id ).filter( matches ).map( ( it ) => renderItem( it, depth + 1 ) )}
          </>
        ) }
      </div>
    );
  };

  return (
    <>
      <div className="area-header">
        <span className="editor-icon" title="Outliner"><Icon name="outliner" /></span>
        <label className="search" style={{ flex: 1 }}>
          <Icon name="search" size={13} />
          <input placeholder="Search" value={q} onChange={( e ) => setQ( e.target.value )} />
        </label>
        <button
          className="btn ghost"
          title={`New collection${activeCollection ? " (inside the active one)" : ""}`}
          onClick={() => setRenaming( st().newCollection( activeCollection ) )}
        >
          <Icon name="collection" size={14} />
          <Icon name="plus" size={10} />
        </button>
      </div>
      <div className="tree" onContextMenu={( e ) => collectionMenu( e, null )} onClick={( e ) => e.target === e.currentTarget && st().setSelection( [] )}>
        <div
          className={`ol-row coll ${activeCollection === null ? "coll-active" : ""} ${dropOn === "root" ? "drop" : ""}`}
          data-drop="root"
          style={{ ["--indent" as string]: "0px" }}
          onClick={() => st().setActiveCollection( null )}
          onContextMenu={( e ) => collectionMenu( e, null )}
          title="The whole map: new things go here unless a collection is active"
        >
          <span className="chev" />
          <span className="ico">{assets ? <BlIcon name="outliner_collection" size={14} /> : <Icon name="mountain" size={14} />}</span>
          <span className="name">{assets ? "Scene Collection" : <RichText text={mapName} />}</span>
          {!assets && <span className="count">{items.length + trees.reduce( ( n, k ) => n + k.count, 0 )}</span>}
        </div>
        {renderTrees()}
        {childCols( null ).map( ( c ) => renderCollection( c, 1 ) )}
        {childItems( null ).filter( matches ).map( ( it ) => renderItem( it, 1 ) )}
        {items.length === 0 && collections.length === 0 && !trees.length && <div className="empty">Nothing placed yet. Right-click to make a collection.</div>}
      </div>
      <div ref={ghost} className="ol-ghost" />
      {menu && <PopupMenu anchor={menu.at} items={menu.items} onClose={() => setMenu( null )} />}
    </>
  );
}
