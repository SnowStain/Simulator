import {askSoul} from '../decision.mjs';
import {rigLabel,shortName} from './lineupNames';
import {mountPrivateMatrix} from '../matrixArmor';
import {LED_COLORS} from '../teamMaterials';
import type {TeamId} from '../types';
import {MenuBar} from './MenuBar';
import {touch} from '../mobile/device';
import {displayScale} from './hangarView';
import {FirstFrame,Hangar} from './Hangar';
import {useEffect,useRef,useState,type ComponentRef} from 'react';
import {Canvas,type ThreeEvent,type RootState} from '@react-three/fiber';
import {OrbitControls} from '@react-three/drei';
import {Box3,Matrix3,Matrix4,Mesh,MeshStandardMaterial,Quaternion,Shape,Vector3} from 'three';
import {faces,inspectArmor,placement} from './privateArmor';
import {calibrated,isTdt,mountLayout,tdtPreview} from './privateOptics';
import {MountEditor,MountMarkers} from './MountEditor';
import type {MountKey} from './privateRig';
import {MotionEditor} from './MotionEditor';
import {options,tr} from './options';
import {ArrowRight,FileUp,Download,Save,RotateCcw,Box,ScanLine,Shield,SlidersHorizontal,Waypoints,Trash2,Mouse,LockKeyhole} from 'lucide-react';
import {type Catalog} from './formation';
import {exportRig,refreshGarage,useGarage,type StoredRig} from './garage';
import {RepositoryImport,type Preset} from './RepositoryImport';
import {AiImport,parseAi} from './AiImport';
import {banks,buttonLabel,buildRig,encode,keyGroups,keys,sources,validate,type Joint,type Plate,type Rig} from './privateRig';
import './privateBay.css';

const detector=new Shape();
detector.moveTo(.0505,.048);
for(const [x,y] of [[-.0505,.048],[-.0555,.043],[-.0555,-.043],[-.0505,-.048],[.0505,-.048],[.0555,-.043],[.0555,.043]])
  detector.lineTo(x,y);
detector.closePath();

type StageProps={onDraw?:(view:RootState)=>void;rig:Rig;matrixSlot?:number;team?:TeamId};
function Preview({rig,onDraw,values,pick,editing,modulePick,armor=false,view=0,matrixSlot,team='red'}:StageProps&{modulePick?:boolean;armor?:boolean;view?:number;editing?:boolean;values:number[];pick?:(p:Plate)=>void}){
  const [obj]=useState(()=>buildRig(rig,undefined,team));
  const [fit]=useState(()=>{
    const b=new Box3().setFromObject(obj.root);
    return {center:b.getCenter(new Vector3()).multiplyScalar(-1),scale:editing?2.35/Math.max(.001,b.getSize(new Vector3()).length()):displayScale};
  });
  useEffect(()=>()=>obj.dispose(),[obj]);
  useEffect(()=>{
    if(matrixSlot===undefined)return;
    const light=new MeshStandardMaterial({emissive:LED_COLORS[team]});
    const clear=mountPrivateMatrix(rig,obj,String(matrixSlot),light);
    return ()=>{clear?.();light.dispose();};
  },[matrixSlot,team,rig,obj]);
  useEffect(()=>{obj.root.scale.setScalar(rig.scale);obj.root.position.y=rig.lift;obj.update(0,undefined,0,values);},[obj,rig,values]);
  function select(e:ThreeEvent<MouseEvent>){
    if(!pick||!e.face||e.delta>4)return;
    e.stopPropagation();
    const mesh=e.object,link=mesh.userData.rigLink,node=obj.nodes[link];
    if(!node)return;
    const world=e.face.normal.clone().applyNormalMatrix(new Matrix3().getNormalMatrix(mesh.matrixWorld));
    if(world.dot(e.ray.direction)>0)world.negate();
    const up=new Vector3(0,1,0).addScaledVector(world,-world.y).normalize();
    if(modulePick){
      if(up.lengthSq()<.99)up.set(1,0,0).addScaledVector(world,-world.x).normalize();
      const local=node.matrixWorld.clone().invert();
      pick({link,xyz:node.worldToLocal(e.point.clone()).toArray(),normal:world.transformDirection(local).toArray(),up:up.transformDirection(local).toArray()});
      return;
    }
    if(up.lengthSq()<.99)return;
    if(!(mesh instanceof Mesh))return;
    // Measure the selected planar face in preview space. Center clicks on
    // exported rectangles should not depend on screen pixel precision.
    const point=e.point.clone(),right=world.clone().cross(up),bounds=new Box3();
    const positions=mesh.geometry.getAttribute('position'),v=new Vector3();
    for(let i=0;i<positions.count;i++){
      v.fromBufferAttribute(positions,i).applyMatrix4(mesh.matrixWorld).sub(point);
      if(Math.abs(v.dot(world))<fit.scale*1e-5)bounds.expandByPoint(new Vector3(v.dot(right),v.dot(up),0));
    }
    const size=bounds.getSize(v).divideScalar(fit.scale);
    if(size.x>=.11&&size.x<=.142&&size.y>=.095&&size.y<=.137){
      const mid=bounds.getCenter(new Vector3());
      point.addScaledVector(right,mid.x).addScaledVector(up,mid.y);
    }
    const local=node.matrixWorld.clone().invert();
    pick({link,xyz:node.worldToLocal(point).toArray(),normal:world.transformDirection(local).toArray(),up:up.transformDirection(local).toArray()});
  }
  const controls=useRef<ComponentRef<typeof OrbitControls>>(null);
  const left=editing&&!armor;
  useEffect(()=>{
    const c=controls.current;
    if(c){
      if(left)c.object.position.set(1.55,.95,-2.8);else c.object.position.set(2,1.2,2.4);
      c.target.set(0,0,0);c.update();
    }
  },[view,left]);
  return <Canvas camera={{position:left?[1.55,.95,-2.8]:[2,1.2,2.4],fov:38}} dpr={touch?window.devicePixelRatio:[1,1.5]}>
    <hemisphereLight intensity={3.2}/><directionalLight position={[3,5,4]} intensity={5}/>
    <directionalLight position={[-3,2,-4]} intensity={5} color="#cecaff"/>
    <group scale={fit.scale}><group position={fit.center}><primitive object={obj.root} onClick={select}/>
      {editing&&!armor&&<MountMarkers rig={rig} values={values} focus/>}
      {armor&&rig.armor?.map((p,i)=>{
        if(!p)return null;
        const {center,normal,up,right}=placement(rig,p);
        const rotation=new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right.negate(),up,normal));
        return <mesh key={i} position={center.addScaledVector(normal,.0031)} quaternion={rotation}>
          <shapeGeometry args={[detector]}/><meshBasicMaterial color="#b9ff60" transparent opacity={.58}/>
        </mesh>;
      })}{armor&&<axesHelper args={[.25]}/>}</group></group>
    <OrbitControls ref={controls} makeDefault/>
    {onDraw&&<FirstFrame onDraw={onDraw}/>}
  </Canvas>;
}
export function PrivateStage({rig,matrixSlot,team,onDraw}:StageProps){
  return <div className="bay-stage rig-stage" aria-label={'私人 · '+rig.name}>
    <Preview onDraw={onDraw} key={rig.name+(team??'red')} rig={rig} team={team} matrixSlot={matrixSlot} values={rig.links.map(l=>l.joint.bias)}/>
  </div>;
}

const tabs=[
  ['机体信息',Box],['模块定位',ScanLine],['装甲检录',Shield],['关节控制',SlidersHorizontal],['自定义动作',Waypoints]
] as const;
export function PrivateBay({catalog,local,openGarage,openPreset,close}:{close:()=>void;openPreset:(value:Preset)=>void;catalog:Catalog;local:boolean;openGarage:(r:StoredRig)=>void}){
  const panel=useRef<HTMLDivElement>(null);
  const [tab,setTab]=useState(0),[view,reset]=useState(0),[drag,highlight]=useState(false);
  const [query,search]=useState('');
  const {items}=useGarage();

  const [rig,setRig]=useState<Rig>(),[version,bump]=useState(0);
  const [values,setValues]=useState<number[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const models=catalog.seasons[catalog.default_season].legal_models.map(id=>catalog.models[id]).filter(m=>m.role!=='aerial');
  const model=models.find(m=>m.slot===rig?.baseModel);
  const canLower=!!model?.transform_allowed;
  const [mountPick,selectMount]=useState<MountKey>();
  const [picking,choose]=useState<number>(),[checked,mark]=useState<Rig>();
  function switchTab(i:number){
    choose(undefined);selectMount(undefined);setTab(i);
    if(panel.current)panel.current.scrollTop=0;
  }
  useEffect(()=>{
    const back=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||e.defaultPrevented||busy)return;
      if(picking!==undefined||mountPick){choose(undefined);selectMount(undefined);}
      else close();
    };
    window.addEventListener('keydown',back);
    return ()=>window.removeEventListener('keydown',back);
  },[busy,close,picking,mountPick]);
  function assign(index:number,p:Plate|null){
    if(!rig)return;
    const armor=(rig.armor??[null,null,null,null]).slice();
    armor[index]=p;choose(undefined);setRig({...rig,armor});setError('');
  }
  const mismatch=!canLower&&rig?.motions?.some(m=>m.body);
  const groups=rig?keyGroups(rig):[];
  const occupied=new Set([...Object.values(options.keys),'KeyI','KeyJ','KeyP']);
  const conflicts=[...new Set(groups.flatMap(group=>[...group.keys()].filter(k=>occupied.has(k))))];
  function load(r?:Rig){
    r=r&&calibrated(r);
    switchTab(0);search('');mark(undefined);setRig(r);
    setValues(r&&isTdt(r)?tdtPreview(r,0,0,0):r?.links.map(l=>l.joint.bias)??[]);bump(v=>v+1);setError('');
  }
  async function run(fn:()=>Promise<void>){
    setBusy(true);setError('');
    try{await fn();}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  function change(i:number,patch:Partial<Joint>){
    if(!rig)return;
    const links=rig.links.slice();
    links[i]={...links[i],joint:{...links[i].joint,...patch}};
    setRig({...rig,links});
    if(patch.bias!==undefined)setValues(values.map((v,k)=>k===i?patch.bias!:v));
  }
  async function receive(file:File,baseModel?:number){
    if(busy)throw Error('正在处理机体');
    setBusy(true);setError('');
    try{
      const next=await parseAi(file,rig);
      if(baseModel!==undefined)next.baseModel=baseModel;
      if(next.baseModel!==undefined&&!models.some(m=>m.slot===next.baseModel))throw Error('请选择有效的地面基础机型');
      load(baseModel!==undefined?calibrated(next,true):next);
      return next;
    }catch(e){setError((e as Error).message);throw e;}finally{setBusy(false);}
  }
  async function save(draft:boolean){
    if(!rig)return;
    validate(rig);
    if(!draft){
      if(!model){switchTab(0);throw Error('请选择基础机型');}
      if(mismatch)throw Error('该机型不能收低，请更换基础机型或移除收低动作');
      try{inspectArmor(rig);}catch(e){switchTab(2);throw e;}
      try{mountLayout(rig);}catch(e){switchTab(1);throw e;}
    }
    if(items.some(r=>r.name===rig.name)&&!await askSoul('覆盖同名机体？','本地保存的「'+rig.name+'」将被当前配置替换。','覆盖存档'))return;
    if(draft){await refreshGarage({...rig,baseModel:undefined});close();return;}
    const saved={...rig,baseModel:model!.slot};
    await refreshGarage(saved);
    openGarage(saved);
  }
  const plates=rig?.armor?.filter(Boolean).length??0;
  const modules=Object.keys(rig?.mounts??{}).length;
  const moving=rig?.links.filter(l=>l.joint.kind!=='fixed').length??0;
  const demo=catalog.models[2774];
  function readFile(file?:File){if(file&&!busy)void receive(file).catch(()=>{});}
  return <main className={'rig-bay'+(drag?' rig-drag':'')} aria-label="导入机体"
    onDragOver={e=>{e.preventDefault();highlight(true);}}
    onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))highlight(false);}}
    onDrop={e=>{e.preventDefault();highlight(false);readFile(e.dataTransfer.files[0]);}}>
    <MenuBar className="rig-bar" title={tr('导入机体','匯入機體','Import robot','機体を読み込む')} back={close} busy={busy}>
      <span className="rig-private"><LockKeyhole/>私人</span>
      <div className="rig-actions">
        <button disabled={busy||!rig?.name.trim()} onClick={()=>void run(()=>save(true))}><Save/>保存草稿</button>
        <button disabled={busy||!rig} onClick={()=>void run(async()=>exportRig(rig!))}><Download/>导出</button>
        <button className="rig-use" disabled={busy||!rig?.name.trim()} onClick={()=>void run(()=>save(false))}>{busy?'处理中…':'保存到车库'}<ArrowRight/></button>
      </div>
    </MenuBar>
    <section className="rig-workspace">
      <div className="rig-scene">
        {rig?<div className={'rig-preview'+(picking!==undefined||mountPick?' picking':'')}>
          <Preview editing key={version} rig={rig} values={values} view={view} armor={tab===2}
            modulePick={!!mountPick} pick={mountPick?p=>{
              setRig({...rig,mounts:{...rig.mounts,[mountPick]:p}});selectMount(undefined);setError('');
            }:picking===undefined?undefined:p=>assign(picking,p)}/>
        </div>:demo&&<div className="rig-example"><Hangar wide gallery team="red" model={demo} slot={7} onInspect={()=>{}}/></div>}
        <div className="rig-scene-title">
          <small><i/>{rig?'私人机体':'示例机体'}{(model||!rig)&&'　/　'+(model?.slot??demo?.slot)}</small>
          <h2 title={rig?.name??demo?.name}>{rig?rigLabel(rig)||'未命名机体':demo&&shortName(demo)}</h2>
          {rig&&<div>{rig.links.length} 个连杆　·　{moving} 个可动关节</div>}
        </div>
        {rig&&<div className="rig-view-tools">
          <button onClick={()=>reset(x=>x+1)}><RotateCcw/>重置视角</button>
          <button onClick={()=>setValues(isTdt(rig)?tdtPreview(rig,0,0,0):rig.links.map(l=>l.joint.bias))}>回到初姿</button>
        </div>}
        <div className="rig-view-hint"><Mouse/>{mountPick?'点选模块表面，Esc 取消':picking!==undefined?'点选'+faces[picking]+'装甲受击面，Esc 取消':'拖动旋转　·　滚轮或双指缩放'}</div>
        {rig&&<div className="rig-status">
          <button onClick={()=>switchTab(1)}>模块 <b>{modules} / 3</b></button>
          <button onClick={()=>switchTab(2)}>装甲 <b>{checked===rig?'已检查':plates+' / 4'}</b></button>
          <button onClick={()=>switchTab(4)}>动作 <b>{rig.motions?.length??0} / 5</b></button>
        </div>}
      </div>
      <aside className="rig-dock">
        {rig&&<nav aria-label="机体调试">{tabs.map(([title,Icon],i)=>
          <button key={title} aria-label={title} aria-pressed={tab===i} onClick={()=>switchTab(i)}><Icon/>{['机体','模块','装甲','关节','动作'][i]}</button>)}</nav>}
        <div className="rig-scroll" ref={panel}>
          <div hidden={tab!==0}>
            {!rig&&<div className="rig-intro"><h2>添加私人机体</h2><p>导入模型，调试机构，保存后在车库试驾。</p></div>}
          {rig&&<label className="rig-name">机体名称<input placeholder="输入机体名称" maxLength={100} value={rig.name} onChange={e=>setRig({...rig,name:e.target.value})}/></label>}
          {rig&&<label>展示简称<input placeholder="选填，最多 12 个字符" maxLength={12} value={rig.displayName??''}
            onChange={e=>setRig({...rig,displayName:e.target.value||undefined})}/></label>}
          {rig&&<label>基础机型<select aria-label="基础机型" value={model?.slot??''} onChange={e=>{
            const next=calibrated({...rig,baseModel:Number(e.target.value)},rig.baseModel===undefined);
            setRig(next);if(isTdt(next))setValues(tdtPreview(next,0,0,0));
          }}>
            <option value="" disabled>选择基础驾驶和碰撞机型</option>
            {models.map(m=><option key={m.slot} value={m.slot}>{m.slot} · {shortName(m)}</option>)}
          </select></label>}
          {rig&&<div className="rig-fields">
            <label>缩放<input type="number" min=".001" step=".01" value={rig.scale} onChange={e=>setRig({...rig,scale:Number(e.target.value)})}/></label>
            <label>抬高 / m<input type="number" step=".01" value={rig.lift} onChange={e=>setRig({...rig,lift:Number(e.target.value)})}/></label></div>}

            {rig&&<p className="rig-local">调整参数后切换上方分页。未标定的相机和测速出口沿用基础机型。</p>}
            <h3>{rig?'更换机体':'选择来源'}</h3>
            <label className="rig-import">
              <input type="file" disabled={busy} accept=".urdf,.zip,.soulrig" onChange={e=>{readFile(e.target.files?.[0]);e.target.value='';}}/>
              <FileUp/><strong>选择文件或拖入此处</strong><span>URDF　/　ZIP　/　.soulrig　·　≤ 32 MB</span>
            </label>
            <RepositoryImport catalog={catalog} busy={busy} load={receive} native={openPreset}/>
            <AiImport local={local} rig={rig} models={models.map(m=>m.slot+' '+m.name).join('、')} busy={busy} receive={receive}/>
            <label className="rig-library">本地机库<select aria-label="本地机库" value="" disabled={busy} onChange={e=>load(items.find(r=>r.name===e.target.value))}>
              <option value="" disabled>打开本地机体 · {items.length}</option>
              {items.map(r=><option value={r.name} key={r.name} title={r.name}>{r.baseModel===undefined?'草稿':'私人'} · {rigLabel(r)}</option>)}
            </select></label>
            <p>当前浏览器和端口单独存档，跨设备使用前请导出。</p>
            <details className="rig-help"><summary>文件要求与坐标系</summary>
              <p>ZIP 解压后 ≤ 64 MB，包含一个 URDF 以及引用的 STL、OBJ。保留相对路径，package:// 从包名目录开始。</p>
              <p>URDF 正文 ≤ 200 万字符，最多 128 个连杆、30 万个三角面。X 向前，Z 向上，长度用米。</p>
            </details>
            {rig&&items.some(r=>r.name===rig.name)&&<button className="rig-delete" disabled={busy} onClick={()=>void run(async()=>{
              if(await askSoul('删除机体存档？','将删除本地保存的「'+rig.name+'」。','删除存档','取消','delete')){await refreshGarage(undefined,rig.name);load();}
            })}><Trash2/>删除存档</button>}
          </div>
          <div hidden={tab!==1}>
          {rig&&<MountEditor key={version} rig={rig} values={values} preview={setValues} choose={key=>{choose(undefined);selectMount(key);}}
            pick={mountPick}
            update={next=>{setRig(next);setError('');}}/>}
          </div>
          <div hidden={tab!==2}>
          {rig&&<>
            <h3>装甲检录　{rig.armor?.filter(Boolean).length??0} / 4</h3>
            <div className="rig-plates">
              {faces.map((f,i)=><button key={f} aria-pressed={picking===i} onClick={()=>{selectMount(undefined);choose(picking===i?undefined:i);}}>{f} {rig.armor?.[i]?'✓':'＋'}</button>)}
              <button onClick={()=>void run(async()=>{inspectArmor(validate(rig));mark(rig);})}>检查装甲</button>
            </div>
            <p>{picking===undefined?'选方向后点板面中心，绿色为受击区。':<>{'请点'+faces[picking]+'装甲的受击面中心。'}<button onClick={()=>assign(picking,null)}>清除标记</button></>}</p>
            {checked===rig&&<p className="rig-bindings">四面静态几何检查通过</p>}
            <p>2027 制作规范 V1.1.0 §3.6 · 装配前检查固定连接、朝向、下缘、保护与静态遮挡。以根坐标系对齐底盘，地面高度为 0。实物刚度与运动全程需另行复核。</p>
          </>}
          </div>
          <div hidden={tab!==3}>
          {rig&&<><h3>关节控制　{moving}</h3>
          <input type="search" aria-label="查找关节" placeholder="输入关节名筛选" value={query} onChange={e=>search(e.target.value)}/>
          {rig&&<button onClick={()=>setRig({...rig,links:rig.links.map(l=>l.joint.kind==='fixed'?l:
            {...l,joint:{...l.joint,source:'template',reverse:undefined,velocity:false}})})}>全部跟随原机同名节点</button>}
          <details className="rig-help"><summary>联动、限位和按键组</summary><p>同名跟随仅用于与原机层级、局部坐标一致的模型，直接复制节点姿态。找不到同名节点时保持零位。</p>
          <p>位置模式取「输入 × 增益 + 零位」。速度模式从零位累积，松键停在当前位置。负增益反向。拖动滑杆仅试动，角度用弧度，位移用米。按键与原驾驶操作同时生效。</p>
          <p>同组同键会联动，可用不同增益控制方向和行程。按 [ 或 ] 切换已配置的组，切组自动松键。位置模式回零位，速度模式保持。没有小键盘时可用标点键。</p></details>
          {groups.map((group,i)=>group.size>0&&<p key={i} className="rig-bindings">第 {i+1} 组　{[...group].map(([k,list])=>buttonLabel(k)+' → '+list.join(' + ')).join('　')}</p>)}
          {!!conflicts.length&&<p role="alert">{conflicts.map(buttonLabel).join('、')} 与驾驶或菜单快捷键重叠，建议换键。</p>}
          {!moving?<p>这台机体只有固定关节。</p>:query&&!rig.links.some(l=>l.joint.kind!=='fixed'&&l.joint.name.includes(query))&&<p>没有匹配的可动关节。</p>}
          {rig?.links.map(({joint:j},i)=>j.kind!=='fixed'&&j.name.includes(query)&&<article key={i}>
            <strong>{j.name}</strong>　{j.kind} · {j.kind==='continuous'?'连续旋转':Number(j.min.toFixed(4))+' ~ '+Number(j.max.toFixed(4))}
            <div className="rig-fields">
              <select aria-label={j.name+' 输入'} value={j.source} onChange={e=>change(i,{source:e.target.value,reverse:undefined})}>
                {Object.entries(sources).map(([key,v])=><option value={key} key={key}>{v}</option>)}</select>
              <select disabled={j.source==='template'} aria-label={j.name+' 模式'} value={+j.velocity} onChange={e=>change(i,{velocity:e.target.value==='1'})}><option value="0">位置</option><option value="1">速度</option></select>
              <label>增益<input disabled={j.source==='template'} type="number" step=".1" value={j.gain} onChange={e=>change(i,{gain:Number(e.target.value)})}/></label>
              <label>零位<input disabled={j.source==='template'} type="number" step=".01" value={j.bias} onChange={e=>change(i,{bias:Number(e.target.value)})}/></label>
            </div>
            {keys.includes(j.source)&&<div className="rig-fields">
              <label>按键组<select aria-label={j.name+' 按键组'} value={j.bank??0} onChange={e=>change(i,{bank:Number(e.target.value)})}>
                {banks.map(n=><option key={n} value={n}>第 {n+1} 组</option>)}
              </select></label>
              <label>反向键
              <select value={j.reverse??''} onChange={e=>change(i,{reverse:e.target.value||undefined})}>
                <option value="">不绑定</option>
                {keys.filter(k=>k!==j.source).map(k=><option key={k} value={k}>{buttonLabel(k)}</option>)}
              </select></label></div>}
            <input aria-label={j.name+' 试动'} type="range" min={j.min} max={j.max} step="any" value={values[i]??0} onChange={e=>setValues(values.map((v,k)=>i===k?Number(e.target.value):v))}/>
          </article>)}</>}
          </div>
          <div hidden={tab!==4}>
          {rig&&tab===4&&<MotionEditor key={version} rig={rig} body={canLower} values={values} update={r=>{setRig(r);setError('');}} preview={setValues}/>}
          {mismatch&&<p role="alert">基础机型不支持收低动作</p>}
          </div>
        </div>
        <footer>
          {error&&<p role="alert">{error}</p>}
          {rig&&tab<4&&<button className="rig-next" onClick={()=>switchTab(tab+1)}>下一步 · {tabs[tab+1][0]}<ArrowRight/></button>}
          <p>私人房间开赛前上传　·　每台 ≤ 2.8 MB，合计 ≤ 6 MB</p>
        </footer>
      </aside>
    </section>
  </main>;
}
