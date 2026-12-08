'use strict';
// Local interactive installer. The pairing key is entered into Firebase CLI,
// never read by this script, written to source, or passed as a command argument.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const readline = require('node:readline/promises');
const root = __dirname;
const defaultProject = 'shop-portal-bbbbb';
const defaultERP = 'https://msc.gurukulhostel.in';
const mscHosting = 'https://minervaacademy.web.app';
function config(project, erp) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw Error('Enter a valid Firebase project ID, not the project display name.');
  const url = new URL(erp);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !/^[a-z0-9.-]+$/i.test(url.hostname) || !/^[a-z0-9/_-]*$/i.test(url.pathname) || /\/wp-json(?:\/|$)/.test(url.pathname)) throw Error('Enter the HTTPS ERP base URL, without wp-json, query parameters, or credentials.');
  const base = url.origin + url.pathname.replace(/\/+$/, '');
  return {file:path.join(root,'functions','.env.'+project), body:['MNC_ENABLED=false','MNC_SECURITY_VERIFIED=false','MNC_TARGET_SESSION=2027-28','MNC_CENTERS=GHUMARWIN,DHARAMSHALA','MNC_ERP_REPORT_URL='+base+'/wp-json/minerva-connect/v1/report',''].join('\n')};
}
function run(cmd,args,cwd=root){const r=spawnSync(cmd,args,{cwd,stdio:'inherit',shell:process.platform==='win32'});if(r.error)throw Error(cmd+' could not start: '+r.error.message);if(r.status!==0)throw Error(cmd+' failed; exit code '+r.status+'. Deployment stopped.');}
async function main(){
  console.log('Minerva Connect 1.3.0 | session 2027-28 | connection test only');
  console.log('ERP: '+defaultERP+' | MSC Hosting: '+mscHosting);
  console.log('Original uploaded MSC config uses '+defaultProject+'. Verify in Firebase Console. Staging recommended; this installer deploys with student synchronization OFF. No original MSC files are edited.');
  if (Number(process.versions.node.split('.')[0])!==22) throw Error('Install/use Node.js 22 before setup.');
  run('firebase',['--version']);run('npm',['--version']);
  const rl=readline.createInterface({input:process.stdin,output:process.stdout});let project,c,confirm;
  try {project=(await rl.question('Verified Firebase project ID ['+defaultProject+']: ')).trim()||defaultProject;const erp=(await rl.question('ERP HTTPS base URL ['+defaultERP+']: ')).trim()||defaultERP;c=config(project,erp);console.log('Environment file: '+c.file+'\n'+c.body);if(fs.existsSync(c.file)&&fs.readFileSync(c.file,'utf8').replace(/\r\n/g,'\n')!==c.body)throw Error('Existing environment differs. Review it manually; installer will not overwrite it.');if(project===defaultProject)console.log('CAUTION: this is the existing MSC project from the original ZIP. Back up and disable any older connector first. This deployment is for connection diagnostics only; it may incur Firebase charges.');confirm=(await rl.question('Type CONNECT-ONLY to confirm this project and deploy with sync OFF: ')).trim();} finally {rl.close();}
  if(confirm!=='CONNECT-ONLY'){console.log('Cancelled; no configuration changed.');return;}
  if(!fs.existsSync(c.file))fs.writeFileSync(c.file,c.body,{flag:'wx',mode:0o600});
  console.log('Log in to Firebase if requested.');run('firebase',['login']);
  console.log('At the Firebase secret prompt, paste the NEW key saved in WordPress. Do not paste it into code or this command.');
  run('firebase',['functions:secrets:set','MNC_PAIRING_KEY','--project',project]);
  run('npm',['install'],path.join(root,'functions'));
  console.log('Deploying ONLY minerva-connect-standalone. Cancel unexpected deletion prompts.');
  run('firebase',['deploy','--only','functions:minerva-connect-standalone','--project',project]);
  console.log('Copy the actual mncStandaloneApply HTTPS URL into WordPress Connect Settings. Run Connect Diagnostics. Data synchronization is still OFF. See README.md for security checks before activation.');
}
module.exports={config,defaultProject,defaultERP,mscHosting};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
