export function modeFrom(url){
 const uri=new URL(url,'https://nearsend.invalid');
 if(uri.searchParams.get('mode')==='group')return 'group';
 if(uri.searchParams.get('mode')==='direct'||uri.pathname.replace(/\/$/,'')==='/direct')return 'direct';
 return 'group';
}
export function modePath(mode){return mode==='direct'?'/?mode=direct':'/';}
