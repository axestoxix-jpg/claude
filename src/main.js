import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { DiscordSDK } from "@discord/embedded-app-sdk";
import "./style.css";

const $ = id => document.getElementById(id);
const ui = {
  welcome: $("welcome"), hud: $("hud"), loading: $("loading"), connection: $("connection"),
  settings: $("settingsPanel"), inventory: $("inventoryPanel"), notice: $("notice"),
  interaction: $("interactionHint"), count: $("playerCount"), fps: $("fps"),
  bagContents: $("bagContents"), bagTitle: $("bagTitle"), bagEyebrow: $("bagEyebrow"), bagNote: $("bagNote")
};
const isTouch = matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0;
const DISCORD_APP_ID = import.meta.env.VITE_DISCORD_CLIENT_ID || "1498688593861021878";
// Discord public application key; not a bot token or client secret.
const DISCORD_PUBLIC_KEY = "cc7e11bf55bf9ff1969d042050e57631b90683a6e8e1d522344cf17422c46e3a";
const params = new URLSearchParams(location.search);
let roomId = params.get("room") || "ridge-lobby";
let playerName = params.get("name") || "Explorer";
let discordSdk = null;
let discordAuth = null;
const settings = {
  sensitivity: Number(localStorage.getItem("upward-sensitivity") || 1),
  music: Number(localStorage.getItem("upward-music") ?? 35),
  musicOn: localStorage.getItem("upward-music-on") !== "false",
  quality: localStorage.getItem("upward-quality") || "auto"
};

let scene, camera, renderer, world, playerBody, playerMesh, playerCollider;
let socket, myId = null, roomFull = false, inventory = ["Water flask", "Trail mix"], remotePlayers = new Map();
let pickupMeshes = new Map(), takenItems = new Set(), crates = [], running = false, yaw = 0, pitch = -0.18;
let lastSend = 0, frameCount = 0, fpsClock = 0, lastFrame = performance.now(), noticeTimer = 0;
let musicContext = null, musicGain = null, musicOsc = null;
const keys = new Set();
const input = { x: 0, z: 0, jump: false, cameraPointer: null, lastPointerX: 0, lastPointerY: 0 };
const spawnItems = [
  { id:"berries-east", name:"Wild berries", type:"FOOD", x:8, y:0.55, z:-8, color:0xb54f71 },
  { id:"apple-trail", name:"Trail apple", type:"FOOD", x:-9, y:0.6, z:-5, color:0xb9b95c },
  { id:"beans-crate", name:"Camp beans", type:"FOOD", x:14, y:0.55, z:7, color:0xc99b60 },
  { id:"water-flask", name:"Water flask", type:"DRINK", x:-14, y:0.7, z:8, color:0x62a8b7 },
  { id:"energy-bar", name:"Energy bar", type:"FOOD", x:4, y:0.55, z:-18, color:0x9870b5 }
];

function showNotice(message) {
  ui.notice.textContent = message;
  ui.notice.classList.add("visible");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ui.notice.classList.remove("visible"), 2400);
}
function setConnection(ok, text = ok ? "CONNECTED" : "OFFLINE") {
  ui.connection.classList.toggle("online", ok);
  ui.connection.querySelector("span").textContent = text;
}
function makeNoiseTexture(base, variance = 30, size = 256, cracks = false) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = base; ctx.fillRect(0,0,size,size);
  for (let i=0;i<4200;i++) {
    const v = Math.floor(Math.random()*variance);
    ctx.fillStyle = Math.random()>.5 ? "rgba(255,255,255,"+(v/2550)+")" : "rgba(0,0,0,"+(v/1800)+")";
    const s = Math.random()*3+0.5;
    ctx.fillRect(Math.random()*size,Math.random()*size,s,s);
  }
  if (cracks) {
    for(let i=0;i<90;i++){
      let x=Math.random()*size,y=Math.random()*size;
      ctx.strokeStyle="rgba(28,31,30,.5)";ctx.lineWidth=Math.random()*1.8+.35;ctx.beginPath();ctx.moveTo(x,y);
      for(let j=0;j<5;j++){x+=(Math.random()-.5)*24;y+=Math.random()*18;ctx.lineTo(x,y);}
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.colorSpace=THREE.SRGBColorSpace;
  tex.anisotropy=Math.min(4,renderer?.capabilities.getMaxAnisotropy?.()||1);
  return tex;
}
function makeRockMaterial() {
  const map=makeNoiseTexture("#777b73",42,256,true);
  const rough=makeNoiseTexture("#a5a5a5",70,128,false);rough.colorSpace=THREE.NoColorSpace;
  return new THREE.MeshStandardMaterial({map,roughnessMap:rough,roughness:.94,metalness:.02});
}
function terrainHeight(x,z) {
  return 0.35 + Math.sin(x*.12)*.42 + Math.cos(z*.16)*.32 + Math.sin((x+z)*.08)*.25;
}
function buildTerrain() {
  const size=150, segments=150, geo=new THREE.PlaneGeometry(size,size,segments,segments);
  geo.rotateX(-Math.PI/2);
  const p=geo.attributes.position;
  for(let i=0;i<p.count;i++){const x=p.getX(i),z=p.getZ(i);p.setY(i,terrainHeight(x,z));}
  geo.computeVertexNormals();
  const mat=new THREE.MeshStandardMaterial({map:makeNoiseTexture("#65715f",35,256,true),roughness:.96,roughnessMap:makeNoiseTexture("#b5b5b5",35,128)});
  const ground=new THREE.Mesh(geo,mat);ground.receiveShadow=true;scene.add(ground);
  const floor= RAPIER.ColliderDesc.heightfield(segments,segments,Float32Array.from({length:(segments+1)*(segments+1)},(_,i)=> {
    const ix=i%(segments+1), iz=Math.floor(i/(segments+1));
    return terrainHeight((ix/segments-.5)*size,(iz/segments-.5)*size);
  }),{x:size,y:1,z:size});
  world.createCollider(floor);
}
function addRock(x,y,z,scale=1) {
  const mesh=new THREE.Mesh(new THREE.DodecahedronGeometry(1,1),rockMat);
  mesh.position.set(x,y,z);mesh.scale.set(scale*1.2,scale*.7,scale);mesh.rotation.set(Math.random(),Math.random(),Math.random());
  mesh.castShadow=true;mesh.receiveShadow=true;scene.add(mesh);
}
let rockMat;
function addTree(x,z) {
  const trunk=new THREE.Mesh(new THREE.CylinderGeometry(.12,.2,2.2,7),new THREE.MeshStandardMaterial({color:0x574638,roughness:1}));
  trunk.position.set(x,terrainHeight(x,z)+1,z);trunk.castShadow=true;scene.add(trunk);
  for(let i=0;i<3;i++){const crown=new THREE.Mesh(new THREE.ConeGeometry(1.1-i*.18,1.8,7),new THREE.MeshStandardMaterial({color:i===0?0x47604b:0x58735a,roughness:1}));
    crown.position.set(x,terrainHeight(x,z)+2.3+i*.55,z);crown.castShadow=true;scene.add(crown);}
}
function addCrate(x,y,z) {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(1.1,1.1,1.1),new THREE.MeshStandardMaterial({color:0x98724c,roughness:.86}));
  mesh.position.set(x,y,z);mesh.castShadow=true;scene.add(mesh);
  const body=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x,y,z).setCanSleep(true));
  world.createCollider(RAPIER.ColliderDesc.cuboid(.55,.55,.55).setFriction(.9),body);
  crates.push({mesh,body});
}
function makeExplorer(color=0xd4d8d2) {
  const group=new THREE.Group();
  const body=new THREE.Mesh(new THREE.CapsuleGeometry(.38,.72,5,10),new THREE.MeshStandardMaterial({color,roughness:.78}));
  body.position.y=.85;body.castShadow=true;group.add(body);
  const head=new THREE.Mesh(new THREE.SphereGeometry(.28,12,10),new THREE.MeshStandardMaterial({color:0xe0c5a5,roughness:.82}));
  head.position.y=1.55;head.castShadow=true;group.add(head);
  const pack=new THREE.Mesh(new THREE.BoxGeometry(.48,.58,.24),new THREE.MeshStandardMaterial({color:0x9c6847,roughness:.9}));
  pack.position.set(0,1.02,-.38);pack.castShadow=true;group.add(pack);
  return group;
}
function createPickup(item) {
  const group=new THREE.Group();
  const geo=item.type==="DRINK"?new THREE.CylinderGeometry(.22,.22,.55,12):new THREE.SphereGeometry(.27,14,12);
  const mesh=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({color:item.color,roughness:.4,metalness:item.type==="DRINK"?.35:0}));
  mesh.castShadow=true;group.add(mesh);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(.42,.025,6,24),new THREE.MeshBasicMaterial({color:0xe5d7a8,transparent:true,opacity:.7}));
  ring.rotation.x=Math.PI/2;ring.position.y=-.1;group.add(ring);
  group.position.set(item.x,item.y,item.z);scene.add(group);pickupMeshes.set(item.id,{group,item});
}
async function init() {
  await RAPIER.init();
  world=new RAPIER.World({x:0,y:-18,z:0});
  world.timestep=1/60;
  scene=new THREE.Scene();
  scene.background=new THREE.Color(0x9eb7bd);
  scene.fog=new THREE.FogExp2(0x9eb7bd,.009);
  camera=new THREE.PerspectiveCamera(65,innerWidth/innerHeight,.1,260);
  renderer=new THREE.WebGLRenderer({antialias:!isTouch,alpha:false,powerPreference:"high-performance"});
  renderer.setPixelRatio(Math.min(devicePixelRatio,isTouch?1.35:1.8));
  renderer.setSize(innerWidth,innerHeight);
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.08;
  $("game").appendChild(renderer.domElement);
  const hemi=new THREE.HemisphereLight(0xcfe5ef,0x53604c,2.0);scene.add(hemi);
  const sun=new THREE.DirectionalLight(0xffe2bd,3.1);sun.position.set(-24,38,18);sun.castShadow=true;
  sun.shadow.mapSize.set(isTouch?1024:1536,isTouch?1024:1536);
  sun.shadow.camera.left=-45;sun.shadow.camera.right=45;sun.shadow.camera.top=45;sun.shadow.camera.bottom=-45;
  sun.shadow.bias=-.00025;sun.shadow.normalBias=.025;scene.add(sun);
  buildTerrain();
  rockMat=makeRockMaterial();
  for(let i=0;i<90;i++){
    const a=Math.random()*Math.PI*2,r=12+Math.random()*53,x=Math.cos(a)*r,z=Math.sin(a)*r;
    addRock(x,terrainHeight(x,z)+.25,z,.35+Math.random()*1.6);
  }
  for(let i=0;i<35;i++){const x=(Math.random()-.5)*90,z=(Math.random()-.5)*90;if(Math.hypot(x,z)>18)addTree(x,z);}
  addCrate(2,2,1);addCrate(-3,2,-2);
  const water=new THREE.Mesh(new THREE.PlaneGeometry(110,110),new THREE.MeshStandardMaterial({color:0x477d83,roughness:.24,metalness:.12,transparent:true,opacity:.82}));
  water.rotation.x=-Math.PI/2;water.position.set(0,-1.5,-34);scene.add(water);
  playerMesh=makeExplorer();scene.add(playerMesh);
  playerBody=world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0,3,6).setLinearDamping(.85).setAngularDamping(5).lockRotations());
  playerCollider=world.createCollider(RAPIER.ColliderDesc.capsule(.48,.35).setFriction(.9).setRestitution(.02),playerBody);
  spawnItems.forEach(createPickup);
  const discordContext = await setupDiscord();
  if (discordContext) {
    playerName = discordContext.username || playerName;
    roomId = discordContext.instanceId || roomId;
    showNotice("Connected to Discord Activity.");
  }
  connectSocket();
  setupControls();
  applyQuality();
  ui.loading.classList.add("fade");
  setTimeout(()=>ui.loading.remove(),650);
  animate();
}
async function setupDiscord() {
  // Discord Activities are embedded in Discord's iframe and provide frame_id.
  if (!location.search.includes("frame_id=")) return null;
  try {
    discordSdk = new DiscordSDK(DISCORD_APP_ID);
    await discordSdk.ready();
    document.documentElement.dataset.discord = "true";
    const { code } = await discordSdk.commands.authorize({
      client_id: DISCORD_APP_ID,
      response_type: "code",
      state: crypto.randomUUID(),
      prompt: "none",
      scope: ["identify"]
    });
    const response = await fetch("/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code })
    });
    if (!response.ok) throw new Error("Discord token exchange failed (" + response.status + ").");
    const { access_token } = await response.json();
    discordAuth = await discordSdk.commands.authenticate({ access_token });
    if (!discordAuth?.user) throw new Error("Discord authentication returned no user.");
    return {
      username: discordAuth.user.global_name || discordAuth.user.username,
      instanceId: discordSdk.instanceId || params.get("instance_id") || roomId
    };
  } catch (err) {
    console.error("Discord Activity setup failed:", err);
    setConnection(false, "DISCORD AUTH FAILED");
    showNotice("Discord connection failed. Check the Activity URL mapping and OAuth setup.");
    return null;
  }
}
function connectSocket() {
  if (roomFull) return;
  const proto=location.protocol==="https:"?"wss:":"ws:";
  socket=new WebSocket(proto+"//"+location.host+"/ws?room="+encodeURIComponent(roomId));
  socket.addEventListener("open",()=>{setConnection(true);sendSocket({type:"join",name:playerName});});
  socket.addEventListener("close",()=>{
    if (roomFull) { setConnection(false,"ROOM FULL"); return; }
    setConnection(false,"RECONNECTING");
    setTimeout(connectSocket,2500);
  });
  socket.addEventListener("error",()=>setConnection(false,"CONNECTION ISSUE"));
  socket.addEventListener("message",event=>{
    let msg;try{msg=JSON.parse(event.data);}catch{return;}
    if(msg.type==="welcome"){
      myId=msg.id;
      msg.players.forEach(addRemote);
      // The server's list is authoritative: hide pickups collected before we joined.
      const availableItems = new Set(Array.isArray(msg.items) ? msg.items : []);
      for (const [id, pickup] of pickupMeshes) {
        if (!availableItems.has(id)) {
          scene.remove(pickup.group);
          pickupMeshes.delete(id);
          takenItems.add(id);
        }
      }
      updatePlayerCount();
    } else if(msg.type==="playerJoined") {addRemote(msg.player);showNotice(msg.player.name+" joined the expedition.");}
    else if(msg.type==="playerUpdated") {const r=remotePlayers.get(msg.player.id);if(r)r.name=msg.player.name;}
    else if(msg.type==="move") {const r=remotePlayers.get(msg.player.id);if(r){r.target.set(msg.player.x,msg.player.y,msg.player.z);r.yaw=msg.player.yaw;}}
    else if(msg.type==="playerLeft") {removeRemote(msg.id);}
    else if(msg.type==="itemTaken") {takenItems.add(msg.itemId);const p=pickupMeshes.get(msg.itemId);if(p){scene.remove(p.group);pickupMeshes.delete(msg.itemId);}}
    else if(msg.type==="inventory") {inventory=msg.inventory;renderBag();}
    else if(msg.type==="inspectResult") {showBag(msg.player.name,msg.player.inventory,true);}
    else if(msg.type==="full") {
      roomFull = true;
      setConnection(false,"ROOM FULL");
      showNotice("This room is full (20/20). Try another room.");
    }
  });
}
function sendSocket(payload){if(socket?.readyState===WebSocket.OPEN)socket.send(JSON.stringify(payload));}
function addRemote(data) {
  if(remotePlayers.has(data.id)||data.id===myId)return;
  const mesh=makeExplorer(0x9eb6c4);mesh.position.set(data.x,data.y,data.z);scene.add(mesh);
  remotePlayers.set(data.id,{mesh,name:data.name,target:new THREE.Vector3(data.x,data.y,data.z),yaw:data.yaw||0,inventory:data.inventory||[]});
  updatePlayerCount();
}
function removeRemote(id){const r=remotePlayers.get(id);if(r){scene.remove(r.mesh);remotePlayers.delete(id);}updatePlayerCount();}
function updatePlayerCount(){ui.count.textContent=(remotePlayers.size+1)+" / 20 EXPLORERS";}
function setupControls() {
  addEventListener("keydown",e=>{keys.add(e.code);if(["Space","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.code))e.preventDefault();
    if(e.code==="KeyE")interact();if(e.code==="KeyF")inspectNearest();if(e.code==="Space")input.jump=true;
    if(e.code==="Escape"){ui.settings.classList.add("hidden");ui.inventory.classList.add("hidden");}});
  addEventListener("keyup",e=>{keys.delete(e.code);if(e.code==="Space")input.jump=false;});
  const canvas=renderer.domElement;
  canvas.addEventListener("pointerdown",e=>{if(e.pointerType==="mouse"&&e.button===0){input.cameraPointer=e.pointerId;input.lastPointerX=e.clientX;input.lastPointerY=e.clientY;canvas.setPointerCapture(e.pointerId);}});
  canvas.addEventListener("pointermove",e=>{
    if(e.pointerId===input.cameraPointer){const dx=e.clientX-input.lastPointerX,dy=e.clientY-input.lastPointerY;input.lastPointerX=e.clientX;input.lastPointerY=e.clientY;yaw-=dx*.004*settings.sensitivity;pitch=THREE.MathUtils.clamp(pitch-dy*.003*settings.sensitivity,-.75,.35);}
    else if(e.pointerType==="touch"&&e.clientX>innerWidth*.38){if(input.cameraPointer===null){input.cameraPointer=e.pointerId;input.lastPointerX=e.clientX;input.lastPointerY=e.clientY;}else if(input.cameraPointer===e.pointerId){const dx=e.clientX-input.lastPointerX,dy=e.clientY-input.lastPointerY;input.lastPointerX=e.clientX;input.lastPointerY=e.clientY;yaw-=dx*.006*settings.sensitivity;pitch=THREE.MathUtils.clamp(pitch-dy*.004*settings.sensitivity,-.75,.35);}}
  });
  const endPointer=e=>{if(e.pointerId===input.cameraPointer)input.cameraPointer=null;};
  canvas.addEventListener("pointerup",endPointer);canvas.addEventListener("pointercancel",endPointer);
  const joystick=$("joystick"),stick=$("stick");
  let joyPointer=null;
  joystick.addEventListener("pointerdown",e=>{joyPointer=e.pointerId;joystick.setPointerCapture(e.pointerId);moveJoy(e);});
  joystick.addEventListener("pointermove",e=>{if(e.pointerId===joyPointer)moveJoy(e);});
  const endJoy=e=>{if(e.pointerId===joyPointer){joyPointer=null;input.x=0;input.z=0;stick.style.transform="translate(0,0)";}};
  joystick.addEventListener("pointerup",endJoy);joystick.addEventListener("pointercancel",endJoy);
  function moveJoy(e){const r=joystick.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+r.height/2;let dx=(e.clientX-cx)/(r.width*.34),dy=(e.clientY-cy)/(r.height*.34);const l=Math.hypot(dx,dy);if(l>1){dx/=l;dy/=l;}input.x=dx;input.z=dy;stick.style.transform="translate("+dx*28+"px,"+dy*28+"px)";}
  $("mobileJump").addEventListener("pointerdown",()=>input.jump=true);$("mobileJump").addEventListener("pointerup",()=>input.jump=false);$("mobileJump").addEventListener("pointercancel",()=>input.jump=false);
  $("mobileGrab").addEventListener("click",interact);$("mobileInspect").addEventListener("click",inspectNearest);
  $("startBtn").addEventListener("click",()=>{running=true;ui.welcome.classList.add("hidden");ui.hud.classList.remove("hidden");showNotice("Find supplies and help your crew reach the ridge.");});
  $("howBtn").addEventListener("click",()=>$("howText").classList.toggle("hidden"));
  $("settingsBtn").addEventListener("click",openSettings);$("settingsHudBtn").addEventListener("click",openSettings);
  $("closeSettings").addEventListener("click",()=>ui.settings.classList.add("hidden"));
  $("bagBtn").addEventListener("click",()=>showBag(playerName,inventory,false));
  $("closeBag").addEventListener("click",()=>ui.inventory.classList.add("hidden"));
  $("sensitivity").value=settings.sensitivity;$("sensitivityValue").textContent=settings.sensitivity.toFixed(1)+"×";
  $("sensitivity").addEventListener("input",e=>{settings.sensitivity=Number(e.target.value);$("sensitivityValue").textContent=settings.sensitivity.toFixed(1)+"×";localStorage.setItem("upward-sensitivity",settings.sensitivity);});
  $("musicVolume").value=settings.music;$("musicValue").textContent=settings.music+"%";
  $("musicVolume").addEventListener("input",e=>{settings.music=Number(e.target.value);$("musicValue").textContent=settings.music+"%";if(musicGain)musicGain.gain.value=settings.music/100*.025;localStorage.setItem("upward-music",settings.music);});
  $("musicToggle").textContent=settings.musicOn?"ON":"OFF";$("musicToggle").classList.toggle("active",settings.musicOn);
  $("musicToggle").addEventListener("click",()=>{settings.musicOn=!settings.musicOn;$("musicToggle").textContent=settings.musicOn?"ON":"OFF";$("musicToggle").classList.toggle("active",settings.musicOn);localStorage.setItem("upward-music-on",settings.musicOn);if(musicGain)musicGain.gain.value=settings.musicOn?settings.music/100*.025:0;});
  $("qualitySelect").value=settings.quality;$("qualitySelect").addEventListener("change",e=>{settings.quality=e.target.value;localStorage.setItem("upward-quality",settings.quality);applyQuality();});
  addEventListener("resize",onResize);
}
function openSettings(){ui.settings.classList.remove("hidden");}
function showBag(name,items,other) {
  ui.bagEyebrow.textContent=other?"TEAMMATE SUPPLIES":"YOUR SUPPLIES";ui.bagTitle.textContent=other?name.toUpperCase()+"'S BAG":"BACKPACK";
  ui.bagNote.textContent=other?"You are viewing this explorer's supplies. Ask before taking anything.":"Find more food and drink around the ridge.";
  renderBag(items);ui.inventory.classList.remove("hidden");
}
function renderBag(items=inventory) {
  const list=Array.isArray(items)?items:inventory;
  ui.bagContents.innerHTML=list.length?list.map((item,i)=>'<div class="bag-item"><span class="item-icon">'+(item.toLowerCase().includes("water")?"◉":item.toLowerCase().includes("apple")||item.toLowerCase().includes("berries")?"✿":"▧")+'</span><span>'+escapeHtml(item)+'</span><small>×1</small></div>').join(""):'<div class="empty-bag">Your backpack is empty.</div>';
}
function escapeHtml(value){return String(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function nearestPickup() {
  let best=null,dist=4.5;
  for(const p of pickupMeshes.values()){const d=Math.hypot(playerMesh.position.x-p.group.position.x,playerMesh.position.z-p.group.position.z);if(d<dist){dist=d;best=p;}}
  return best;
}
function interact() {
  if(!running)return;
  const p=nearestPickup();
  if(p){sendSocket({type:"take",itemId:p.item.id});if(!socket||socket.readyState!==WebSocket.OPEN){inventory.push(p.item.name);takenItems.add(p.item.id);scene.remove(p.group);pickupMeshes.delete(p.item.id);renderBag();}showNotice("Picked up "+p.item.name+".");return;}
  const crate=crates.find(c=>c.mesh.position.distanceTo(playerMesh.position)<3.2);
  if(crate){const dir=new THREE.Vector3(Math.sin(yaw),0,Math.cos(yaw));crate.body.applyImpulse({x:dir.x*2,y:1.2,z:dir.z*2},true);showNotice("You pushed the supply crate.");return;}
  showNotice("Nothing close enough to grab.");
}
function inspectNearest() {
  let target=null,dist=4.5;
  for(const [id,r] of remotePlayers){const d=r.mesh.position.distanceTo(playerMesh.position);if(d<dist){dist=d;target=id;}}
  if(target)sendSocket({type:"inspect",targetId:target});else showNotice("Move closer to another explorer to inspect their bag.");
}
function applyQuality() {
  if(!renderer)return;
  let q=settings.quality;
  if(q==="auto")q=isTouch?"low":"medium";
  const ratio=q==="low"?.85:q==="medium"?1.2:1.7;
  renderer.setPixelRatio(Math.min(devicePixelRatio,ratio));
  renderer.shadowMap.enabled=q!=="low";
  renderer.shadowMap.needsUpdate=true;
  scene.fog.density=q==="high"?.007:.009;
  renderer.toneMappingExposure=q==="high"?1.12:1.06;
}
function onResize(){if(!camera||!renderer)return;camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();renderer.setSize(innerWidth,innerHeight);}
function startMusic() {
  if(!settings.musicOn||musicContext)return;
  try{
    musicContext=new AudioContext();musicGain=musicContext.createGain();musicGain.gain.value=settings.music/100*.018;musicGain.connect(musicContext.destination);
    musicOsc=musicContext.createOscillator();musicOsc.type="sine";musicOsc.frequency.value=110;musicOsc.connect(musicGain);musicOsc.start();
  }catch{}
}
function updateLocal(dt) {
  if(!playerBody)return;
  const forward=(keys.has("KeyW")||keys.has("ArrowUp")?-1:0)+(keys.has("KeyS")||keys.has("ArrowDown")?1:0)+input.z;
  const side=(keys.has("KeyD")||keys.has("ArrowRight")?1:0)+(keys.has("KeyA")||keys.has("ArrowLeft")?-1:0)+input.x;
  const move=new THREE.Vector3(side,0,forward);if(move.lengthSq()>1)move.normalize();
  move.applyAxisAngle(new THREE.Vector3(0,1,0),yaw);
  const vel=playerBody.linvel(),speed=keys.has("ShiftLeft")?8.2:5.4;
  playerBody.setLinvel({x:move.x*speed,y:vel.y,z:move.z*speed},true);
  if(input.jump||keys.has("Space")) {
    const hit=world.castRay(new RAPIER.Ray({x:playerMesh.position.x,y:playerMesh.position.y+.05,z:playerMesh.position.z},{x:0,y:-1,z:0}),.78,true);
    if(hit){playerBody.applyImpulse({x:0,y:6.5,z:0},true);input.jump=false;}
  }
  const pos=playerBody.translation();playerMesh.position.set(pos.x,pos.y-.75,pos.z);
  if(move.lengthSq()>.01){yaw=Math.atan2(move.x,move.z);playerMesh.rotation.y=yaw;}
  const target=new THREE.Vector3(pos.x,pos.y+2.1,pos.z+5.5);
  const offset=new THREE.Vector3(Math.sin(yaw)*7,3.2+pitch*5,Math.cos(yaw)*7);
  camera.position.lerp(new THREE.Vector3(pos.x+offset.x,pos.y+offset.y,pos.z+offset.z),1-Math.pow(.001,dt));
  camera.lookAt(pos.x,pos.y+1.15,pos.z);
  const now=performance.now();
  if(now-lastSend>50){lastSend=now;sendSocket({type:"move",x:pos.x,y:pos.y-.75,z:pos.z,yaw});}
}
function animate(now=performance.now()) {
  requestAnimationFrame(animate);
  const dt=Math.min((now-lastFrame)/1000,.04);lastFrame=now;
  world.timestep=1/60;world.step();
  if(running)updateLocal(dt);
  for(const c of crates){const p=c.body.translation(),r=c.body.rotation();c.mesh.position.set(p.x,p.y,p.z);c.mesh.quaternion.set(r.x,r.y,r.z,r.w);}
  for(const r of remotePlayers.values()){r.mesh.position.lerp(r.target,.2);r.mesh.rotation.y=r.yaw;}
  for(const p of pickupMeshes.values()){p.group.rotation.y+=dt*.5;p.group.position.y=p.item.y+Math.sin(now*.0015+p.item.x)*.08;}
  const near=running&&nearestPickup();ui.interaction.classList.toggle("hidden",!near);
  if(near)ui.interaction.textContent="E · PICK UP "+near.item.name.toUpperCase();
  renderer.render(scene,camera);
  frameCount++;if(now-fpsClock>1000){ui.fps.textContent=Math.round(frameCount*1000/(now-fpsClock))+" FPS";frameCount=0;fpsClock=now;}
  if(running&&settings.musicOn&&!musicContext)startMusic();
}
init().catch(err=>{console.error(err);$("errorToast").textContent="Could not initialize 3D scene: "+err.message;$("errorToast").classList.remove("hidden");ui.loading.classList.add("fade");});
