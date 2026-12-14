/**
 * 塔罗的翻牌与分享脚本。
 *
 * 分享走底部浮层：先在浏览器里拼 SVG → canvas → PNG，浮层里放一张
 * 可直接长按保存的图（微信 WebView 对 blob 图长按保存支持不稳，所以预览
 * 用 data URL）。保存只保留长按这一种；「直接分享」给支持文件分享的浏览器。
 * 中文字体只有客户端有，服务端 sharp 还得带字体文件，不值得。
 */
export function tarotScript(token: string, lang: 'zh' | 'en' = 'zh'): string {
  const L = (zh: string, en: string): string => (lang === 'en' ? en : zh);
  return `<script>
  (function(){
    var EN=${lang === 'en' ? 'true' : 'false'};
    var T={
      busy:${JSON.stringify(L('正在生成分享图…', 'Generating image…'))},
      save:${JSON.stringify(L('长按图片保存到手机，再发朋友圈', 'Long-press the image to save, then share'))},
      fail:${JSON.stringify(L('生成失败，关掉再试一次', 'Failed — close and try again'))},
      noShare:${JSON.stringify(L('这个浏览器不能直接分享，长按上面的图片保存即可', 'This browser can’t share directly — long-press the image to save'))},
      shareTitle:${JSON.stringify(L('今日塔罗', 'Daily Tarot'))},
      shareText:${JSON.stringify(L('这张牌，发出去', 'Send this card'))},
      qrTitle:${JSON.stringify(L('扫码抽你的今天', 'Scan for your daily draw'))},
      qrSub:${JSON.stringify(L('每天三张 · 22 张大阿卡纳', 'Three a day · 22 major arcana'))},
      qrBrand:${JSON.stringify(L('PULSE · 每日塔罗', 'PULSE · DAILY TAROT'))},
      tarotLabel:${JSON.stringify(L('每日塔罗 · TAROT', 'DAILY TAROT'))},
      question:${JSON.stringify(L('今天想问你', 'TODAY’S QUESTION'))},
      doLabel:${JSON.stringify(L('宜', 'DO'))},
      avoidLabel:${JSON.stringify(L('忌', 'AVOID'))},
      footer:${JSON.stringify(
        L(
          'Pulse · 每天一份中文 GitHub 简报，还有一副塔罗',
          'Pulse · a daily GitHub digest, with a tarot deck',
        ),
      )}
    };
    var box=document.getElementById('tarot');
    if(!box) return;
    var reads=box.querySelector('.tarot-reads');
    var note=document.getElementById('tarot-note');
    var data=document.getElementById('tarot-share-data');
    var sheet=document.getElementById('tarot-sheet');
    var sheetImg=document.getElementById('tarot-share-img');
    var tip=document.getElementById('tarot-sheet-tip');
    var shareBtn=document.getElementById('tarot-share');
    var current=null;
    var hideTimer=null;

    function activate(slot){
      var all=box.querySelectorAll('.tarot-read');
      all.forEach(function(r){ r.classList.toggle('on', +r.getAttribute('data-slot')===slot); });
    }
    function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
    function wrap(text,max){
      text=String(text);
      var out=[],line='';
      if(text.indexOf(' ')>=0){
        var words=text.split(' ');
        for(var i=0;i<words.length;i++){
          var word=words[i];
          if(!word) continue;
          while(word.length>max){
            if(line){ out.push(line); line=''; }
            out.push(word.slice(0,max));
            word=word.slice(max);
          }
          if(!word) continue;
          if(line&&line.length+1+word.length>max){ out.push(line); line=word; }
          else line=line?line+' '+word:word;
        }
      }else{
        for(var j=0;j<text.length;j++){ line+=text.charAt(j); if(line.length>=max){ out.push(line); line=''; } }
      }
      if(line) out.push(line);
      return out;
    }
    function shareSvg(d){
      var W=720,H=1280;
      var INK='#1a1c2c',PAGE='#FAFAF9',CARD='#FFFDF4',MUTED='#6F7385',AMBER='#8A6A2F';
      var SANS='PingFang SC,Microsoft YaHei,sans-serif';
      var SERIF="Georgia,'Songti SC','Noto Serif SC',SimSun,serif";
      var qLines=wrap(d.question,EN?30:20);
      var question=qLines.slice(0,4);
      if(qLines.length>4) question[3]=question[3].slice(0,EN?28:18)+'…';
      var now=new Date();
      var qStart=752,qLineH=40;
      var tagY=qStart+(question.length-1)*qLineH+28;
      var name=String(d.name||'');
      var nameSize=name.length>13?30:(name.length>9?34:42);
      var art=d.art||'';
      var artG='<g transform="translate(232 224) scale(16)">'
        +(d.reversed==='1'?'<g transform="rotate(180 8 8)">':'')+art+(d.reversed==='1'?'</g>':'')
        +'</g>';
      function tagText(label,text){return label+' · '+text;}
      function tagSize(s){return s.length>28?15:(s.length>22?17:(s.length>16?19:21));}
      function slip(x,label,text,bg,ink){
        var labelText=tagText(label,text);
        return '<rect x="'+(x+4)+'" y="'+(tagY+4)+'" width="288" height="58" fill="'+INK+'"/>'
          +'<rect x="'+x+'" y="'+tagY+'" width="288" height="58" fill="'+bg+'" stroke="'+INK+'" stroke-width="3"/>'
          +'<text x="'+(x+144)+'" y="'+(tagY+36)+'" text-anchor="middle" font-size="'+tagSize(labelText)+'" font-weight="600" fill="'+ink+'" font-family="'+SANS+'">'+esc(labelText)+'</text>';
      }
      var qr='';
      var panelY=Math.max(1000,tagY+58+40);
      if(data&&data.getAttribute('data-qr-path')){
        var n=+data.getAttribute('data-qr-size')||0;
        var scale=Math.max(1,Math.floor(128/Math.max(1,n)));
        var qrW=n*scale;
        var qx=78+Math.floor((128-qrW)/2);
        var qy=panelY+Math.floor((150-qrW)/2);
        qr='<rect x="61" y="'+(panelY+5)+'" width="608" height="150" fill="'+INK+'"/>'
          +'<rect x="56" y="'+panelY+'" width="608" height="150" fill="#FFFFFF" stroke="'+INK+'" stroke-width="3"/>'
          +'<g transform="translate('+qx+' '+qy+') scale('+scale+')"><path d="'+data.getAttribute('data-qr-path')+'" fill="'+INK+'"/></g>'
          +'<text x="232" y="'+(panelY+58)+'" font-size="24" font-weight="700" fill="'+INK+'" font-family="'+SANS+'">'+esc(T.qrTitle)+'</text>'
          +'<text x="232" y="'+(panelY+90)+'" font-size="16" fill="'+MUTED+'" font-family="'+SANS+'">'+esc(T.qrSub)+'</text>'
          +'<text x="232" y="'+(panelY+124)+'" font-size="12" letter-spacing="2" fill="'+AMBER+'" font-family="'+SANS+'">'+esc(T.qrBrand)+'</text>';
      }
      return '<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'">'
        +'<rect width="'+W+'" height="'+H+'" fill="'+PAGE+'"/>'
        +'<text x="56" y="74" font-size="26" font-weight="700" letter-spacing="5" fill="'+INK+'" font-family="'+SERIF+'">PULSE</text>'
        +'<text x="56" y="102" font-size="13" letter-spacing="3" fill="'+AMBER+'" font-family="'+SANS+'">'+esc(T.tarotLabel)+'</text>'
        +'<text x="664" y="80" text-anchor="end" font-size="18" fill="'+MUTED+'" font-family="'+SERIF+'">'+(now.getMonth()+1)+'/'+now.getDate()+'</text>'
        +'<line x1="56" y1="124" x2="664" y2="124" stroke="'+INK+'" stroke-width="2"/>'
        +'<rect x="168" y="168" width="400" height="496" fill="'+INK+'"/>'
        +'<rect x="160" y="160" width="400" height="496" fill="'+CARD+'" stroke="'+INK+'" stroke-width="3"/>'
        +'<text x="360" y="204" text-anchor="middle" font-size="26" letter-spacing="2" fill="'+AMBER+'" font-family="'+SERIF+'">'+esc(d.numeral)+'</text>'
        +artG
        +'<text x="360" y="536" text-anchor="middle" font-size="'+nameSize+'" font-weight="600" fill="'+INK+'" font-family="'+SERIF+'">'+esc(name)+'</text>'
        +'<text x="360" y="588" text-anchor="middle" font-size="20" letter-spacing="2" fill="#7A5A1F" font-family="'+SANS+'">'+esc(d.orient)+'</text>'
        +'<text x="360" y="708" text-anchor="middle" font-size="18" letter-spacing="4" fill="'+AMBER+'" font-family="'+SANS+'">'+esc(T.question)+'</text>'
        +question.map(function(line,i){return '<text x="360" y="'+(qStart+i*qLineH)+'" text-anchor="middle" font-size="28" font-weight="600" fill="'+INK+'" font-family="'+SANS+'">'+esc(line)+'</text>';}).join('')
        +slip(56,T.doLabel,d.good,'#EAF3DE','#2F5D2F')
        +slip(376,T.avoidLabel,d.bad,'#FCEBEB','#C0392B')
        +qr
        +'<text x="360" y="1232" text-anchor="middle" font-size="15" fill="'+MUTED+'" font-family="'+SANS+'">'+esc(T.footer)+'</text>'
        +'</svg>';
    }
    function renderShare(d,cb){
      var svg=shareSvg(d);
      var blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'});
      var url=URL.createObjectURL(blob);
      var img=new Image();
      img.onload=function(){
        var c=document.createElement('canvas'); c.width=720; c.height=1280;
        var ctx=c.getContext('2d'); ctx.drawImage(img,0,0);
        URL.revokeObjectURL(url);
        c.toBlob(function(png){
          if(!png){ cb(null); return; }
          cb({blob:png,dataUrl:c.toDataURL('image/png')});
        },'image/png');
      };
      img.onerror=function(){ URL.revokeObjectURL(url); cb(null); };
      img.src=url;
    }
    function showSheet(){
      if(hideTimer){ clearTimeout(hideTimer); hideTimer=null; }
      sheet.hidden=false;
      document.body.style.overflow='hidden';
      requestAnimationFrame(function(){ sheet.classList.add('on'); });
    }
    function hideSheet(){
      sheet.classList.remove('on');
      document.body.style.overflow='';
      hideTimer=setTimeout(function(){ sheet.hidden=true; hideTimer=null; },220);
    }
    function setBusy(busy){
      if(shareBtn) shareBtn.disabled=busy;
    }
    function openShare(d){
      showSheet();
      if(current&&current.key===d.name+d.orient){
        sheetImg.src=current.dataUrl;
        tip.textContent=T.save;
        setBusy(false);
        return;
      }
      setBusy(true);
      tip.textContent=T.busy;
      renderShare(d,function(result){
        if(!result){ tip.textContent=T.fail; return; }
        current={key:d.name+d.orient,blob:result.blob,dataUrl:result.dataUrl,
          name:'pulse-tarot-'+new Date().toISOString().slice(0,10)+'.png'};
        sheetImg.src=current.dataUrl;
        tip.textContent=T.save;
        setBusy(false);
      });
    }
    function shareCurrent(){
      if(!current) return;
      var file=null;
      try{ file=new File([current.blob],current.name,{type:'image/png'}); }catch(e){}
      if(file&&navigator.canShare&&navigator.canShare({files:[file]})){
        navigator.share({files:[file],title:T.shareTitle}).catch(function(){});
        return;
      }
      tip.textContent=T.noShare;
    }
    if(shareBtn) shareBtn.addEventListener('click',shareCurrent);
    if(sheet){
      sheet.querySelectorAll('[data-sheet-close]').forEach(function(el){
        el.addEventListener('click',hideSheet);
      });
    }
    box.addEventListener('click',function(e){
      var shareBtnHit=e.target.closest('[data-tarot-share]');
      if(shareBtnHit){
        e.preventDefault();
        var cur=box.querySelector('.tarot-read.on')||box.querySelector('.tarot-read');
        if(!cur) return;
        openShare({
          numeral:cur.getAttribute('data-numeral'),
          name:cur.getAttribute('data-name'),
          orient:cur.getAttribute('data-orient'),
          question:cur.getAttribute('data-question'),
          good:cur.getAttribute('data-good'),
          bad:cur.getAttribute('data-bad'),
          art:cur.getAttribute('data-art'),
          reversed:cur.getAttribute('data-reversed')
        });
        return;
      }
      var card=e.target.closest('.tc');
      if(!card) return;
      var slot=+card.getAttribute('data-tarot-slot');
      if(card.classList.contains('on')){ activate(slot); return; }
      card.disabled=true;
      var body=new URLSearchParams(); body.set('slot',String(slot));
      fetch('/api/panel?view=mobile&action=tarot-flip&t=${encodeURIComponent(token)}',{
        method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
      }).then(function(r){return r.json();}).then(function(j){
        card.disabled=false;
        if(!j.ok) return;
        card.classList.add('on');
        var face=card.querySelector('.tc-face');
        if(face) face.innerHTML=j.faceHtml||'';
        if(j.html&&reads&&!reads.querySelector('[data-slot="'+slot+'"]')) reads.insertAdjacentHTML('beforeend',j.html);
        activate(slot);
        if(note&&j.note) note.textContent=j.note;
      }).catch(function(){ card.disabled=false; });
    });
  })();
  </script>`;
}
