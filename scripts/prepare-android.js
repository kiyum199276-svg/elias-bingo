const fs=require("fs");const path=require("path");
const root=process.cwd(),out=path.join(root,"www");
fs.rmSync(out,{recursive:true,force:true});fs.mkdirSync(out,{recursive:true});
const skip=new Set([".git","node_modules","android","www",".github","scripts"]);
function copyDir(src,dst){for(const ent of fs.readdirSync(src,{withFileTypes:true})){if(src===root&&skip.has(ent.name))continue;const a=path.join(src,ent.name),b=path.join(dst,ent.name);if(ent.isDirectory()){fs.mkdirSync(b,{recursive:true});copyDir(a,b);}else if(/\.(html|js|css|json|webmanifest|png|jpg|jpeg|webp|svg|ico|woff2?|mp3|wav|ogg|m4a)$/i.test(ent.name)){fs.copyFileSync(a,b);}}}
copyDir(root,out);
if(!fs.existsSync(path.join(out,"index.html")))throw new Error("index.html missing from Android web assets");
console.log("Prepared Android web assets in www/");
