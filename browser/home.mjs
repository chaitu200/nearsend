import {mountDirect} from './app.mjs';
import {mountGroup} from './group.mjs';
import {modeFrom,modePath} from './mode.mjs';
const $=id=>document.getElementById(id);
const options={direct:$('mode-direct'),group:$('mode-group')};
const panels={direct:$('direct-template'),group:$('group-template')};
const mounts={direct:mountDirect,group:mountGroup};
let active=null,session=null;
function select(mode,{inviteHash='',push=true}={}){
 if(active===mode)return true;
 const block=session?.switchBlock();
 $('mode-status').textContent=block||'';
 if(block)return false;
 session?.unmount();
 const carrier=document.createElement('div');
 carrier.append(panels[mode].content.cloneNode(true));
 $('active-panel').replaceChildren(carrier);
 session=mounts[mode](carrier,inviteHash);
 active=mode;
 for(const [key,button] of Object.entries(options))button.setAttribute('aria-pressed',String(mode===key));
 if(push)history.pushState(null,'',modePath(mode));
 return true;
}
if(window.top!==window.self){
 // Browser-native Save As and downloads can be blocked in a preview frame.
 // Start pairing only after opening the same link as a full browser page.
 $('open-full-page').href=location.href;
 $('preview-notice').hidden=false;
} else {
 $('sharing-controls').hidden=false;
 for(const [mode,button] of Object.entries(options)){
  button.onclick=()=>select(mode);
 }
 select(modeFrom(location.href),{inviteHash:location.hash,push:false});
 window.addEventListener('popstate',()=>{
  if(!select(modeFrom(location.href),{inviteHash:location.hash,push:false}))history.replaceState(null,'',modePath(active));
 });
}
