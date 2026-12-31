import { launchBrowser } from '../../../../tools/test-browser.mjs';
// FIRE_WEB_DIST points the no-Orca test engine at the candidate build.
// The archive page loads its own release JS, CSS, fonts, and fixture components.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const [base,archive] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here,'../../../..');
const shots = path.join(repo,'.gate/notices');
const fixture = fs.readFileSync(path.join(here,'notice_spacing_fixture.tsx'),'utf8');
const require = createRequire(import.meta.url);
const {PNG} = require(path.join(path.dirname(require.resolve('playwright-core/package.json')),'lib/utilsBundle.js'));
const browser = await launchBrowser(chromium, {headless:true,args:['--disable-audio-output','--disable-gpu','--js-flags=--max-old-space-size=512']});

async function openPage(source, archiveDist) {
  const {outputFiles} = await build({
    absWorkingDir:source, tsconfig:path.join(source,'tsconfig.json'), bundle:true, write:false,
    stdin:{contents:fixture,resolveDir:source,loader:'tsx'},loader:{'.css':'empty'},external:['pdfjs-dist/*'],jsx:'automatic',
    globalName:'noticeFixtures',format:'iife',define:{'process.env.NODE_ENV':'"production"','import.meta.url':'location.href'},
  });
  const context = await browser.newContext({viewport:{width:1440,height:1000},deviceScaleFactor:1,reducedMotion:'reduce'});
  await context.addInitScript(()=>{
    localStorage.setItem('fire.home','fx');
    localStorage.setItem('constellation.appearance.themeId','pitch');
    localStorage.setItem('constellation.appearance.mode','dark');
  });
  const page=await context.newPage();
  if (archiveDist) await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (url.origin!==base || url.pathname.startsWith('/api/')) return route.continue();
    const file=path.join(archiveDist,url.pathname==='/'?'index.html':decodeURIComponent(url.pathname));
    if (!fs.existsSync(file)) return route.continue();
    await route.fulfill({path:file});
  });
  await page.goto(base);
  await page.locator('.fm-rail [data-home="fx"]').click();
  await page.locator('[data-session-id="fx~fixture-history"]').first().click();
  await page.locator('.se-composer-textarea').waitFor();
  const hide=page.getByRole('button',{name:'Hide panel',exact:true});
  if (await hide.count()) await hide.click();
  await page.evaluate(()=>document.fonts.ready);
  await page.mouse.move(0,0);
  await page.addScriptTag({content:outputFiles[0].text});
  await page.evaluate(()=>{window.noticeStage=noticeFixtures.mount();});
  const client=await context.newCDPSession(page);
  return {
    page,
    async resize(width) { await page.setViewportSize({width,height:1000}); await page.waitForFunction(()=>[...document.querySelectorAll('.fm-message-rail')].every(el=>!el.hasAttribute('data-awake'))); await page.evaluate(()=>document.fonts.ready); },
    async show(names) { return page.evaluate(async names=>{
      noticeStage.render(names);
      await Promise.all([...document.querySelectorAll('[data-specimen] img')].map(img=>img.decode().catch(()=>{})));
      await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      return noticeStage.parts();
    },names); },
    async shot() {
      await page.waitForFunction(()=>{
        const rail=document.querySelector('.fm-message-rail');
        return !rail || getComputedStyle(rail).opacity==='0.4';
      });
      const {width,height}=page.viewportSize();
      const {data}=await client.send('Page.captureScreenshot',{
        format:'png', optimizeForSpeed:true, captureBeyondViewport:true,
        clip:{x:0,y:0,width,height,scale:1},
      });
      const png=Buffer.from(data,'base64');
      assert.equal(png.readUInt32BE(16),width,'full viewport width');
      assert.equal(png.readUInt32BE(20),height,'full viewport height');
      return png;
    },
  };
}
const gaps=parts=>parts.slice(1).map((part,i)=>part.y-parts[i].y-parts[i].height);
function countDifferences(a,b) {
  if(a.equals(b)) return 0;
  const l=PNG.sync.read(a),r=PNG.sync.read(b);
  assert.equal(l.width,r.width); assert.equal(l.height,r.height);
  let diff=0;
  for(let i=0;i<l.data.length;i+=4) {
    if(l.data.readUInt32LE(i)!==r.data.readUInt32LE(i)) diff++;
  }
  return diff;
}
const closeEnough=(a,b,label)=>assert.ok(a>=0 && Math.abs(a-b)<=1,`${label}: got ${a}, queued reference ${b}`);
async function verifyConvertOffer() {
  const chat=process.env.FIRE_E2E_CHAT;
  assert.ok(chat,'the real-engine harness supplies the throwaway chat');
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  await page.goto(base);
  await page.locator(`[data-session-id="${chat}"]`).first().click();
  await page.locator('.fm-attach-input').setInputFiles({name:'fixture.HEIC',mimeType:'image/heic',buffer:Buffer.from('fixture')});
  const offer=page.locator('.fm-attention-line',{hasText:'Convert to'});
  await offer.waitFor({timeout:20000});
  assert.equal(await offer.evaluate(el=>!el.closest('.se-control-dock') && !el.closest('.compact-transcript-content')),true);
  await offer.getByRole('button',{name:'Close'}).click();
  console.log('HEIC offer verified on the line above the composer for '+chat);
}

async function compareTranscript() {
  fs.mkdirSync(shots,{recursive:true});
  const before=await openPage(archive,path.join(archive,'apps/fire/dist-live'));
  const after=await openPage(repo);
  const pages=[before,after];
  const names=await after.page.evaluate(()=>noticeFixtures.kinds);
  let frames=0;
  for(const width of [1440,1024,600]) {
    await Promise.all(pages.map(p=>p.resize(width)));
    // The unmodified history from the fixture home also passes through the native app end to end.
    for(const p of pages) await p.page.evaluate(()=>{
      noticeStage.nativeHistory(true);
      const viewport=document.querySelector('.floor-conversation .compact-transcript-content').parentElement;
      viewport.scrollTop=viewport.scrollHeight;
    });
    // Scrolling dispatches its wake on the next frame. Sample once the real rail
    // has finished its scroll feedback in both releases.
    await Promise.all(pages.map(p=>p.page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))));
    await Promise.all(pages.map(p=>p.page.waitForFunction(()=>{
      const rail=document.querySelector('.fm-message-rail');
      return !rail || getComputedStyle(rail).opacity==='0.4';
    })));
    const nativeShots=await Promise.all(pages.map(p=>p.shot()));
    for(const [i,shot] of nativeShots.entries()) {
      fs.writeFileSync(path.join(shots,`${width}-native-plain-${i?'after':'before'}.png`),shot);
    }
    assert.equal(countDifferences(...nativeShots),0,width+' native plain history full window');
    for(const p of pages) await p.page.evaluate(()=>noticeStage.nativeHistory(false));
    // The transcript's two rhythm tokens (native-chat-notices.css): speaker gap and box gap.
    const [messageGap, boxGap]=await after.page.evaluate(()=>{
      const s=getComputedStyle(document.querySelector('.compact-transcript-content'));
      return ['--fm-transcript-speaker-gap','--fm-transcript-box-gap'].map(name=>parseFloat(s.getPropertyValue(name))*parseFloat(getComputedStyle(document.documentElement).fontSize));
    });
    assert.ok(messageGap>boxGap && boxGap>0);
    const reference=[messageGap,boxGap,messageGap];
    const originalRetry=gaps(await before.show(['before','retry','reconnect','after']));
    console.log(width+'px archive retry pair '+originalRetry.join('/')+'px');
    const matrix=await after.page.evaluate(({names,reference})=>{
      let count=0;
      for(const a of names) for(const b of names) {
        for(const [previous,next] of [['before','after'],['after','before']]) {
          noticeStage.render([previous,a,b,next]);
          const parts=noticeStage.parts();
          for(let i=0;i<3;i++) {
            const gap=parts[i+1].y-parts[i].y-parts[i].height;
            if(gap<0 || Math.abs(gap-reference[i])>1) throw Error([previous,a,b,next,i,gap,reference[i]].join(' '));
          }
        }
        count++;
      }
      return count;
    },{names,reference});
    const native=await after.page.evaluate(()=>noticeStage.fileGaps());
    native.forEach((v,i)=>closeEnough(v,reference[i],width+' native file group '+i));
    const nested=await after.page.evaluate(()=>noticeStage.nestedTrailingGaps());
    for (const [label,gap] of nested) closeEnough(gap,messageGap,width+' '+label);
    const cases=[[],...names.flatMap((name,i)=>[[name],[name,name],[name,names[(i+1)%names.length]]])];
    let changed=0;
    for(const noticeNames of cases) {
      const label=noticeNames.join('-')||'plain';
      const arrangement=['before',...noticeNames,'after'];
      const [old,now]=await Promise.all(pages.map(p=>p.show(arrangement)));
      if(noticeNames.length) {
        const measured=gaps(now);
        measured.forEach((v,i)=>closeEnough(v,reference[i===0?0:i===measured.length-1?2:1],width+' '+label+' '+i));
      }
      now.forEach((part,i)=>{
        for(const key of ['x','width','height']) assert.equal(part[key],old[i][key],width+' '+label+' '+part.name+' '+key);
      });
      const [rawBefore,rawAfter]=await Promise.all(pages.map(p=>p.shot()));
      const raw=countDifferences(rawBefore,rawAfter);
      if(['plain','retry-reconnect','approval-queue','file-file'].includes(label)) {
        fs.writeFileSync(path.join(shots,`${width}-${label}-before.png`),rawBefore);
        fs.writeFileSync(path.join(shots,`${width}-${label}-after.png`),rawAfter);
      }
      if(!noticeNames.length) assert.equal(raw,0,width+' plain full window');
      else if(raw) {
        changed++;
        await after.page.evaluate(ys=>noticeStage.align(ys),old.map(p=>p.y));
        const aligned=await after.shot();
        const remaining=countDifferences(rawBefore,aligned);
        if(remaining) {
          for(const [phase,shot] of [['before',rawBefore],['after',rawAfter],['aligned',aligned]])
            fs.writeFileSync(path.join(shots,`failed-${phase}.png`),shot);
          console.error({width,label,old,now});
        }
        assert.equal(remaining,0,width+' '+label+' full window after restoring only row Y offsets');
      }
      frames++;
    }
    assert.ok(changed>0);
    console.log(width+'px reference before/between/after '+reference.join('/')+'px, '+cases.length+' full-window comparisons, '+changed+' spacing-only changes, '+matrix+' ordered pairs, plain 0 pixels changed.');
  }
  console.log(names.length+' family cases, '+frames+' full-window comparisons.');
}
try {
  if(archive==='--heic') await verifyConvertOffer();
  else await compareTranscript();
} finally { await browser.close(); }
