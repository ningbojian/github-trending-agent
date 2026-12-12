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
      var out=[],line='';
      for(var i=0;i<text.length;i++){ line+=text.charAt(i); if(line.length>=max){ out.push(line); line=''; } }
      if(line) out.push(line);
      return out;
    }
    function star(x,y,s,c){
      return '<path d="M'+x+' '+(y-s)+'L'+(x+s/4)+' '+(y-s/4)+'L'+(x+s)+' '+y+'L'+(x+s/4)+' '+(y+s/4)+'L'+x+' '+(y+s)+'L'+(x-s/4)+' '+(y+s/4)+'L'+(x-s)+' '+y+'L'+(x-s/4)+' '+(y-s/4)+'Z" fill="'+c+'"/>';
    }
    function shareSvg(d){
      var W=720,H=1280;
      var qLines=wrap(d.question,EN?24:18);
      var question=qLines.slice(0,3);
      if(qLines.length>3) question[2]=question[2].slice(0,17)+'…';
      var now=new Date();
      // 固定公式的星点：同一张牌每次生成同一张图，不闪。
      var stars='';
      for(var i=0;i<70;i++){
        var sx=(i*149+37)%696+12;
        var sy=(i*223+19)%1252+14;
        var sr=(i%9===0)?2.4:((i%4===0)?1.5:0.8);
        stars+='<circle cx="'+sx+'" cy="'+sy+'" r="'+sr+'" fill="#FFF3CC" opacity="'+(i%6===0?0.75:0.3)+'"/>';
      }
      var winPath='M190 530 V330 Q190 190 360 190 Q530 190 530 330 V530 Z';
      var winInner='M202 518 V334 Q202 202 360 202 Q518 202 518 334 V518 Z';
      var cardPath='M56 1170 V300 Q56 120 360 120 Q664 120 664 300 V1170 Z';
      var cardInner='M70 1156 V306 Q70 134 360 134 Q650 134 650 306 V1156 Z';
      var rays='';
      for(var r=0;r<16;r++){
        var a=Math.PI*2*r/16;
        rays+='<line x1="'+(360+Math.cos(a)*58).toFixed(1)+'" y1="'+(370+Math.sin(a)*58).toFixed(1)+'" x2="'+(360+Math.cos(a)*168).toFixed(1)+'" y2="'+(370+Math.sin(a)*168).toFixed(1)+'" stroke="#E8A33A" stroke-width="2" opacity="0.28"/>';
      }
      function diamond(x,y,s,c){return '<path d="M'+x+' '+(y-s)+'L'+(x+s)+' '+y+'L'+x+' '+(y+s)+'L'+(x-s)+' '+y+'Z" fill="'+c+'" stroke="#1a1c2c" stroke-width="1.5"/>';}
      function slip(x,label,text,fill,ink){
        return '<rect x="'+x+'" y="958" width="260" height="62" fill="'+fill+'" stroke="url(#gold)" stroke-width="2"/>'
          +'<rect x="'+(x+6)+'" y="964" width="248" height="50" fill="none" stroke="#FFF3CC" stroke-width="1" stroke-dasharray="3 3" opacity="0.35"/>'
          +'<circle cx="'+(x+32)+'" cy="989" r="18" fill="url(#gold)"/>'
          +'<text x="'+(x+32)+'" y="996" text-anchor="middle" font-size="20" font-weight="700" fill="#1a1c2c" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+label+'</text>'
          +'<text x="'+(x+64)+'" y="997" font-size="21" fill="'+ink+'" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(text)+'</text>';
      }
      var qr='';
      if(data&&data.getAttribute('data-qr-path')){
        var n=+data.getAttribute('data-qr-size')||0;
        var scale=Math.min(5,100/Math.max(1,n));
        var qrW=n*scale, qx=180, qy=1040;
        qr='<rect x="'+(qx-8)+'" y="'+(qy-8)+'" width="'+(qrW+16)+'" height="'+(qrW+16)+'" fill="#FFF9EC" stroke="url(#gold)" stroke-width="2"/>'
          +'<rect x="'+(qx-3)+'" y="'+(qy-3)+'" width="'+(qrW+6)+'" height="'+(qrW+6)+'" fill="none" stroke="#1a1c2c" stroke-width="1"/>'
          +'<g transform="translate('+qx+' '+qy+') scale('+scale+')"><path d="'+data.getAttribute('data-qr-path')+'" fill="#1a1c2c"/></g>'
          +'<line x1="290" y1="1048" x2="290" y2="1140" stroke="#D9A441" stroke-width="1" opacity="0.6"/>'
          +'<text x="308" y="1074" font-size="21" fill="#1a1c2c" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.qrTitle)+'</text>'
          +'<text x="308" y="1102" font-size="14" letter-spacing="1" fill="#7A4A16" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.qrSub)+'</text>'
          +'<text x="308" y="1128" font-size="11" letter-spacing="3" fill="#B8862F" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.qrBrand)+'</text>';
      }
      var art=d.art||'';
      var artG='<g transform="translate(228 248) scale(16.5)">'
        +(d.reversed==='1'?'<g transform="rotate(180 8 8)">':'')+art+(d.reversed==='1'?'</g>':'')
        +'</g>';
      return '<svg xmlns="http://www.w3.org/2000/svg" width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'">'
        +'<defs>'
        +'<linearGradient id="sky" x1="0" y1="0" x2="0.35" y2="1"><stop offset="0" stop-color="#141830"/><stop offset="0.55" stop-color="#1E2340"/><stop offset="1" stop-color="#0C0F20"/></linearGradient>'
        +'<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F6D77A"/><stop offset="0.45" stop-color="#D9A441"/><stop offset="0.7" stop-color="#B8862F"/><stop offset="1" stop-color="#F2C94C"/></linearGradient>'
        +'<radialGradient id="glow"><stop offset="0" stop-color="#F2C94C" stop-opacity="0.35"/><stop offset="0.55" stop-color="#E8A33A" stop-opacity="0.12"/><stop offset="1" stop-color="#E8A33A" stop-opacity="0"/></radialGradient>'
        +'<radialGradient id="vig" cx="0.5" cy="0.45" r="0.75"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></radialGradient>'
        +'<pattern id="paper" width="18" height="18" patternUnits="userSpaceOnUse"><rect width="18" height="18" fill="#FFF9EC"/><circle cx="2.5" cy="2.5" r="0.8" fill="#EADFC4"/><circle cx="12" cy="10" r="0.5" fill="#F0E6D0"/></pattern>'
        +'<clipPath id="winclip"><path d="'+winPath+'"/></clipPath>'
        +'</defs>'
        +'<rect width="'+W+'" height="'+H+'" fill="url(#sky)"/>'
        +stars
        +'<rect width="'+W+'" height="'+H+'" fill="url(#vig)"/>'
        +'<rect x="16" y="16" width="688" height="1248" fill="none" stroke="url(#gold)" stroke-width="4"/>'
        +'<rect x="28" y="28" width="664" height="1224" fill="none" stroke="#4A4F6E" stroke-width="1"/>'
        +'<path d="M16 52 V16 H52" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +'<path d="M28 44 V28 H44" fill="none" stroke="#8E7CC3" stroke-width="1"/>'
        +diamond(34,34,3,'#D9A441')
        +'<path d="M704 52 V16 H668" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +'<path d="M692 44 V28 H676" fill="none" stroke="#8E7CC3" stroke-width="1"/>'
        +diamond(686,34,3,'#D9A441')
        +'<path d="M16 1228 V1264 H52" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +'<path d="M28 1236 V1252 H44" fill="none" stroke="#8E7CC3" stroke-width="1"/>'
        +diamond(34,1246,3,'#D9A441')
        +'<path d="M704 1228 V1264 H668" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +'<path d="M692 1236 V1252 H676" fill="none" stroke="#8E7CC3" stroke-width="1"/>'
        +diamond(686,1246,3,'#D9A441')
        +star(38,150,8,'#D9A441')+star(682,206,7,'#D9A441')
        +star(34,650,6,'#8E7CC3')+star(686,742,6,'#8E7CC3')
        +star(38,1120,8,'#D9A441')+star(682,1090,7,'#D9A441')
        +'<text x="360" y="58" text-anchor="middle" font-size="20" letter-spacing="9" fill="url(#gold)" font-family="Georgia,serif">PULSE</text>'
        +'<text x="360" y="86" text-anchor="middle" font-size="12" letter-spacing="6" fill="#8E8AA0" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.tarotLabel)+'</text>'
        +'<text x="650" y="66" text-anchor="end" font-size="16" fill="#B9B2C8" font-family="Georgia,serif">'+(now.getMonth()+1)+'/'+now.getDate()+'</text>'
        +'<line x1="272" y1="104" x2="342" y2="104" stroke="#3A3F5C" stroke-width="1"/>'
        +'<line x1="378" y1="104" x2="448" y2="104" stroke="#3A3F5C" stroke-width="1"/>'
        +diamond(360,104,5,'#D9A441')
        +'<path d="'+cardPath+'" transform="translate(10 10)" fill="#05060D" opacity="0.5"/>'
        +'<path d="'+cardPath+'" fill="url(#paper)" stroke="url(#gold)" stroke-width="5"/>'
        +'<path d="'+cardInner+'" fill="none" stroke="#1a1c2c" stroke-width="2"/>'
        +'<path d="M84 1146 V1128 H102" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +'<path d="M636 1146 V1128 H618" fill="none" stroke="#D9A441" stroke-width="2"/>'
        +star(360,150,6,'#D9A441')
        +'<path d="'+winPath+'" fill="#FFF3CC"/>'
        +'<g clip-path="url(#winclip)">'+rays+'<circle cx="360" cy="360" r="150" fill="url(#glow)"/></g>'
        +'<path d="'+winPath+'" fill="none" stroke="url(#gold)" stroke-width="4"/>'
        +'<path d="'+winInner+'" fill="none" stroke="#7A4A16" stroke-width="1.5"/>'
        +diamond(190,530,4,'#F2C94C')+diamond(530,530,4,'#F2C94C')
        +star(170,214,5,'#D9A441')+star(550,214,5,'#D9A441')
        +star(170,508,4,'#D9A441')+star(550,508,4,'#D9A441')
        +'<rect x="234" y="256" width="264" height="264" fill="#1a1c2c" opacity="0.12"/>'
        +artG
        +'<rect x="228" y="248" width="264" height="264" fill="none" stroke="#1a1c2c" stroke-width="1" opacity="0.35"/>'
        +'<text x="360" y="574" text-anchor="middle" font-size="38" fill="#8a6d1f" font-family="Georgia,serif">'+esc(d.numeral)+'</text>'
        +'<line x1="250" y1="562" x2="315" y2="562" stroke="#B8862F" stroke-width="1"/>'
        +'<line x1="405" y1="562" x2="470" y2="562" stroke="#B8862F" stroke-width="1"/>'
        +diamond(250,562,3,'#D9A441')+diamond(470,562,3,'#D9A441')
        +'<path d="M132 604 H588 L612 640 L588 676 H132 L108 640 Z" fill="url(#gold)" stroke="#1a1c2c" stroke-width="3"/>'
        +'<path d="M108 626 L80 640 L108 654 Z" fill="#B8862F" stroke="#1a1c2c" stroke-width="2"/>'
        +'<path d="M612 626 L640 640 L612 654 Z" fill="#B8862F" stroke="#1a1c2c" stroke-width="2"/>'
        +'<path d="M146 614 H574 L592 640 L574 666 H146 L128 640 Z" fill="none" stroke="#B8862F" stroke-width="1"/>'
        +star(96,640,5,'#F2C94C')+star(624,640,5,'#F2C94C')
        +'<text x="360" y="652" text-anchor="middle" font-size="50" font-weight="700" fill="#1a1c2c" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(d.name)+'</text>'
        +'<rect x="300" y="694" width="120" height="34" fill="#FFF9EC" stroke="#1a1c2c" stroke-width="2"/>'
        +'<rect x="305" y="699" width="110" height="24" fill="none" stroke="#B8862F" stroke-width="1" stroke-dasharray="3 3"/>'
        +'<text x="360" y="717" text-anchor="middle" font-size="18" letter-spacing="2" fill="#7A4A16" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(d.orient)+'</text>'
        +'<line x1="276" y1="752" x2="342" y2="752" stroke="#B8862F" stroke-width="1"/>'
        +'<line x1="378" y1="752" x2="444" y2="752" stroke="#B8862F" stroke-width="1"/>'
        +diamond(360,752,4,'#D9A441')
        +'<text x="360" y="790" text-anchor="middle" font-size="18" letter-spacing="4" fill="#8a6d1f" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.question)+'</text>'
        +'<line x1="300" y1="804" x2="420" y2="804" stroke="#D9A441" stroke-width="1"/>'
        +question.map(function(line,i){return '<text x="360" y="'+(842+i*42)+'" text-anchor="middle" font-size="27" font-weight="600" fill="#1a1c2c" font-family="Songti SC,STSong,SimSun,serif">'+esc(line)+'</text>';}).join('')
        +slip(70,T.doLabel,d.good,'#2F5D2F','#F3F8E8')
        +slip(390,T.avoidLabel,d.bad,'#7A2E2A','#FBE9E7')
        +'<line x1="276" y1="1024" x2="342" y2="1024" stroke="#B8862F" stroke-width="1"/>'
        +'<line x1="378" y1="1024" x2="444" y2="1024" stroke="#B8862F" stroke-width="1"/>'
        +diamond(360,1024,4,'#D9A441')
        +qr
        +'<path d="M330 1196 H390" stroke="#3A3F5C" stroke-width="1"/>'
        +diamond(360,1196,3,'#D9A441')
        +'<text x="360" y="1230" text-anchor="middle" font-size="15" letter-spacing="1" fill="#8E8AA0" font-family="PingFang SC,Microsoft YaHei,sans-serif">'+esc(T.footer)+'</text>'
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
