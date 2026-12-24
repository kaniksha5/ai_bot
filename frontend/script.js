(function(){
  var docs = [], pending = [], pendingNames = [], bots = [], activeBotId=null, chatMessages={};
  var LABELS = {pdf:'PDF', excel:'Excel', word:'Word'};
  var AI_CHAT_BOT_ID='ai-chat';
  var $ = function(id){return document.getElementById(id)};
  var storageKey = function(name){return window.userStorageKey(name)};
  var home=$('home'), know=$('know'), ai=$('ai');
  var navAIChat=$('navAIChat'), navHome=$('navHome'), navKnow=$('navKnow'), navBot=$('navBot');

  var note=document.querySelector('.note');
  if(note) note.textContent='Files are saved on the server and split into chunks automatically.';

  function show(view){
    var h=view==='home', k=view==='know', b=view==='ai';
    home.classList.toggle('hide',!h); know.classList.toggle('hide',!k); ai.classList.toggle('hide',!b);
    navHome.classList.toggle('active',h); navKnow.classList.toggle('active',k); navBot.classList.toggle('active',b);
  }
  navHome.onclick=function(){show('home')};
  navKnow.onclick=$('goKnow').onclick=function(){show('know')};
  navBot.onclick=function(){show('ai')};
  navAIChat.onclick=function(){selectBot(AI_CHAT_BOT_ID)};
  if(window.location.hash==='#knowledge') show('know');
  if(window.location.hash==='#ai') show('ai');

  function allowed(name){
    var e=(name.split('.').pop()||'').toLowerCase();
    return ['pdf','xls','xlsx','csv','doc','docx'].indexOf(e)>-1;
  }
  function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
  function formatSize(n){
    n=Number(n||0);
    if(n<1024) return n+' B';
    if(n<1048576) return (n/1024).toFixed(1)+' KB';
    if(n<1073741824) return (n/1048576).toFixed(2)+' MB';
    return (n/1073741824).toFixed(2)+' GB';
  }
  function kb(n){return formatSize(n)}
  function showErr(msg){var e=$('err');e.textContent=msg;e.classList.toggle('hide',!msg)}
  function documentTime(value){
    if(!value) return 0;
    value=String(value);
    var time=Date.parse(value);
    if(isNaN(time)) time=Date.parse(value.replace(' ','T')+'Z');
    return isNaN(time)?0:time;
  }
  function render(){
    var tb=$('rows'); tb.innerHTML='';
    var query=$('knowledge-search') ? $('knowledge-search').value.trim().toLowerCase() : '';
    var visible=docs.filter(function(d){return d.name.toLowerCase().indexOf(query)>-1});
    var sort=$('knowledge-sort').value;
    visible.sort(function(a,b){
      if(sort==='name') return a.name.localeCompare(b.name,undefined,{sensitivity:'base'});
      var difference=sort==='newest'?
        documentTime(b.uploaded_at)-documentTime(a.uploaded_at):
        documentTime(a.uploaded_at)-documentTime(b.uploaded_at);
      return difference||a.name.localeCompare(b.name,undefined,{sensitivity:'base'});
    });
    visible.forEach(function(d,i){
      var tr=document.createElement('tr');
      tr.innerHTML='<td>'+(i+1)+'</td><td class="name"><a class="document-link" href="/document/'+d.id+'">'+esc(d.name)+'</a></td><td><span class="tag '+d.type+'">'+(LABELS[d.type]||d.type)+'</span></td><td>'+d.chunks+'</td><td class="size">'+esc(formatSize(d.size))+'</td><td><div class="row-actions"><button class="action edit" type="button">Edit</button><button class="action delete" type="button">Delete</button></div></td>';
      tr.querySelector('.edit').onclick=function(){renameDocument(d)};
      tr.querySelector('.delete').onclick=function(){deleteDocument(d)};
      tb.appendChild(tr);
    });
    $('empty').classList.toggle('hide',docs.length>0);
    $('empty').classList.toggle('hide',visible.length>0);
    $('count').textContent=docs.length+(docs.length===1?' document':' documents');
    if($('library-summary')) $('library-summary').textContent=query?visible.length+' result(s)':'All documents';
    renderHomeStats();
    renderRecentDocuments();
  }

  function renameDocument(d){
    window.dialogs.askText({title:'Rename document',label:'Document name',value:d.name,maxLength:255}).then(function(name){
      if(name===null) return;
      return fetch('/api/documents/'+d.id,{
        method:'PATCH',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:name})
      }).then(function(r){
        return r.json().then(function(data){if(!r.ok) throw new Error(data.error||'Rename failed.');return data});
      }).then(function(){
        d.name=name;render();
      });
    }).catch(function(e){window.dialogs.showError(e.message)});
  }

  function deleteDocument(d){
    window.dialogs.askDelete({title:'Delete document?',message:'"'+d.name+'" will be removed. This cannot be undone.'}).then(function(confirmed){
      if(!confirmed) return;
      return fetch('/api/documents/'+d.id,{method:'DELETE'})
        .then(function(r){
          return r.json().then(function(data){if(!r.ok) throw new Error(data.error||'Delete failed.');return data});
        })
        .then(function(){
          docs=docs.filter(function(doc){return doc.id!==d.id});
          syncBotKnowledge();
          render();
          renderBots();
        });
    }).catch(function(e){window.dialogs.showError(e.message)});
  }

  function syncBotKnowledge(){
    var documentIds=docs.map(function(doc){return Number(doc.id)});
    bots.forEach(function(bot){
      if(!Array.isArray(bot.knowledge)) bot.knowledge=[];
      bot.knowledge=bot.allKnowledge?
        documentIds.slice():
        bot.knowledge.map(Number).filter(function(id){return documentIds.indexOf(id)>-1});
    });
    saveBots();
  }

  function load(){
    fetch('/api/documents')
      .then(function(r){return r.json()})
      .then(function(d){
        docs=d;
        syncBotKnowledge();
        render();
        renderBots();
      })
      .catch(function(){$('count').textContent='Cannot reach the server. Is app.py running?'});
  }

  function ensureAIChatBot(){
    var bot=bots.find(function(item){return item.id===AI_CHAT_BOT_ID});
    if(!bot){
      bot={
        id:AI_CHAT_BOT_ID,
        name:'AI chat',
        knowledge:[],
        allKnowledge:true,
        createdAt:new Date().toISOString()
      };
      bots.unshift(bot);
    }else{
      bot.name='AI chat';
      bot.allKnowledge=true;
      if(!Array.isArray(bot.knowledge)) bot.knowledge=[];
    }
    saveBots();
  }

  function loadBots(){
    try{
      var saved=JSON.parse(localStorage.getItem(storageKey('aiBots'))||'[]');
      bots=Array.isArray(saved)?saved:[];
    }catch(e){
      bots=[];
    }
    var savedMessages=localStorage.getItem(storageKey('aiBotMessages'));
    if(savedMessages){
      try{chatMessages=JSON.parse(savedMessages)||{};}catch(e){chatMessages={}}
    }
    ensureAIChatBot();
    renderBots();
    renderHomeStats();
  }

  function saveBots(){
    localStorage.setItem(storageKey('aiBots'),JSON.stringify(bots));
  }

  function activeBot(){
    return bots.find(function(bot){return bot.id===activeBotId});
  }

  function renderBots(){
    var query=$('bot-search').value.trim().toLowerCase();
    var list=$('bot-list'); list.innerHTML='';
    var visible=bots.filter(function(bot){return bot.name.toLowerCase().indexOf(query)>-1});
    var sort=$('bot-sort').value;
    visible.sort(function(a,b){
      if(sort==='name') return a.name.localeCompare(b.name,undefined,{sensitivity:'base'});
      var aTime=Date.parse(a.createdAt||'');
      var bTime=Date.parse(b.createdAt||'');
      if(isNaN(aTime)) aTime=0;
      if(isNaN(bTime)) bTime=0;
      var difference=sort==='newest'?bTime-aTime:aTime-bTime;
      return difference||a.name.localeCompare(b.name,undefined,{sensitivity:'base'});
    });
    visible.forEach(function(bot){
      var button=document.createElement('div');
      button.role='button';
      button.tabIndex=0;
      button.className='bot-item'+(bot.id===activeBotId?' active':'');
      var initial=bot.name.charAt(0).toUpperCase();
      var knowledgeCount=bot.allKnowledge?docs.length:docs.filter(function(doc){
        return bot.knowledge.some(function(id){return Number(id)===Number(doc.id)});
      }).length;
      var actions=bot.allKnowledge?'':'<span class="bot-card-actions">'+
          '<button class="bot-icon edit-bot" type="button" aria-label="Edit bot" title="Edit bot">&#9998;</button>'+
          '<button class="bot-icon delete-bot" type="button" aria-label="Delete bot" title="Delete bot">&#128465;</button>'+
        '</span>';
      button.innerHTML=
        '<div class="bot-card-top">'+
          '<span class="bot-avatar">'+esc(initial)+'</span>'+
          '<span class="bot-title"><strong>'+esc(bot.name)+'</strong></span>'+
          actions+
        '</div>'+
        '<div class="bot-stats">'+
          '<span><strong>'+knowledgeCount+'</strong><small>Knowledge<br>sources</small></span>'+
        '</div>';
      button.onclick=function(){selectBot(bot.id)};
      button.onkeydown=function(e){if(e.key==='Enter'||e.key===' ')selectBot(bot.id)};
      if(!bot.allKnowledge){
        button.querySelector('.edit-bot').onclick=function(e){
          e.stopPropagation();
          editBot(bot.id);
        };
        button.querySelector('.delete-bot').onclick=function(e){
          e.stopPropagation();
          deleteBot(bot.id);
        };
      }
      list.appendChild(button);
    });
    $('bot-empty').classList.toggle('hide',visible.length>0);
    $('bot-empty').textContent=query?'No matching bots.':'No bots created yet.';
    renderHomeStats();
  }

  function renderHomeStats(){
    var chunkCount=docs.reduce(function(total,d){return total+Number(d.chunks||0)},0);
    if($('home-doc-count')) $('home-doc-count').textContent=docs.length;
    if($('home-chunk-count')) $('home-chunk-count').textContent=chunkCount;
    if($('home-bot-count')) $('home-bot-count').textContent=bots.length;
  }

  function renderRecentDocuments(){
    var list=$('recent-docs');
    if(!list) return;
    list.innerHTML='';
    var newest=docs.slice().sort(function(a,b){
      return documentTime(b.uploaded_at)-documentTime(a.uploaded_at)||Number(b.id)-Number(a.id);
    });
    newest.slice(0,4).forEach(function(d){
      var row=document.createElement('a');
      row.className='recent-row';
      row.href='/document/'+d.id;
      row.innerHTML='<span class="recent-type '+d.type+'">'+(LABELS[d.type]||d.type).charAt(0)+'</span><span class="recent-name"><strong>'+esc(d.name)+'</strong><small>'+d.chunks+' chunks · '+formatSize(d.size)+'</small></span><span class="recent-arrow" aria-hidden="true">→</span>';
      list.appendChild(row);
    });
    if(!docs.length) list.innerHTML='<div class="recent-empty">Upload your first document to begin.</div>';
  }

  function selectBot(id){
    activeBotId=id;
    var bot=bots.find(function(item){return item.id===id});
    if(bot){
      sessionStorage.setItem(storageKey('selectedBot'),JSON.stringify(bot));
    }
    window.location.href='/bot/'+encodeURIComponent(id);
  }

  function editBot(id){
    var bot=bots.find(function(item){return item.id===id});
    if(!bot) return;
    window.dialogs.askText({title:'Rename bot',label:'Bot name',value:bot.name,maxLength:60}).then(function(name){
      if(name===null) return;
      bot.name=name;
      saveBots();
      renderBots();
    });
  }

  function deleteBot(id){
    var bot=bots.find(function(item){return item.id===id});
    if(!bot) return;
    window.dialogs.askDelete({title:'Delete bot?',message:'"'+bot.name+'" will be removed. Your documents are kept.'}).then(function(confirmed){
      if(!confirmed) return;
      bots=bots.filter(function(item){return item.id!==id});
      delete chatMessages[id];
      localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
      saveBots();
      if(activeBotId===id){
        activeBotId=null;
      }
      renderBots();
    });
  }

  function openBotModal(){
    $('bot-name').value='';
    $('bot-error').textContent='';
    $('bot-error').classList.add('hide');
    renderBotKnowledgeOptions([]);
    $('bot-modal').classList.remove('hide');
    $('bot-name').focus();
  }

  function closeBotModal(){$('bot-modal').classList.add('hide')}

  function createBot(){
    var name=$('bot-name').value.trim();
    if(!name){
      $('bot-error').textContent='Enter a bot name.';
      $('bot-error').classList.remove('hide');
      return;
    }
    var knowledge=Array.prototype.map.call(
      $('bot-knowledge-list').querySelectorAll('input:checked'),
      function(input){return Number(input.value)}
    );
    var bot={
      id:'bot-'+Date.now(),
      name:name,
      knowledge:knowledge,
      createdAt:new Date().toISOString()
    };
    bots.push(bot);
    saveBots();
    closeBotModal();
    selectBot(bot.id);
  }

  function renderBotKnowledgeOptions(selected){
    var list=$('bot-knowledge-list');
    list.innerHTML='';
    docs.forEach(function(doc){
      var label=document.createElement('label');
      label.className='knowledge-item';
      label.innerHTML='<input type="checkbox" value="'+doc.id+'" '+(selected.indexOf(doc.id)>-1?'checked':'')+'><span><strong>'+esc(doc.name)+'</strong><small>'+LABELS[doc.type]+' · '+formatSize(doc.size)+'</small></span>';
      list.appendChild(label);
    });
    $('bot-knowledge-empty').classList.toggle('hide',docs.length>0);
  }

  function renderKnowledge(){
    var bot=activeBot();
    $('knowledge-panel').classList.toggle('hide',!bot);
    var button=$('add-knowledge');
    button.disabled=!bot;
    $('knowledge-list').classList.add('hide');
    button.textContent='Add Knowledge';
    $('selected-knowledge').innerHTML='';
    if(!bot) return;
    var list=$('knowledge-list'); list.innerHTML='';
    docs.forEach(function(doc){
      var label=document.createElement('label');
      label.className='knowledge-item';
      var checked=bot.knowledge.indexOf(doc.id)>-1;
      label.innerHTML='<input type="checkbox" value="'+doc.id+'" '+(checked?'checked':'')+'><span><strong>'+esc(doc.name)+'</strong><small>'+LABELS[doc.type]+' · '+formatSize(doc.size)+'</small></span>';
      label.querySelector('input').onchange=function(){
        if(this.checked){
          if(bot.knowledge.indexOf(doc.id)<0) bot.knowledge.push(doc.id);
        }else{
          bot.knowledge=bot.knowledge.filter(function(id){return id!==doc.id});
        }
        saveBots();
        renderBots();
        renderKnowledge();
      };
      list.appendChild(label);
    });
    if(!docs.length){
      list.innerHTML='<div class="knowledge-empty">Upload documents in Knowledge first.</div>';
    }
    var selected=docs.filter(function(doc){return bot.knowledge.indexOf(doc.id)>-1});
    $('selected-knowledge').innerHTML=selected.length?
      '<h3>Selected knowledge</h3>'+selected.map(function(doc){return '<div class="selected-item">'+esc(doc.name)+'<span>'+LABELS[doc.type]+'</span></div>'}).join(''):
      '<div class="knowledge-empty">No knowledge selected.</div>';
  }

  function renderChat(){
    var bot=activeBot();
    $('chat-panel').classList.toggle('hide',!bot);
    var messages=$('chat-messages');
    messages.innerHTML='';
    $('chat-bot-name').textContent=bot?bot.name:'Select a bot';
    $('chat-bot-status').textContent=bot?'Ready to answer from selected knowledge':'Choose or create a bot to start chatting.';
    $('chat-input').disabled=!bot;
    $('chat-send').disabled=!bot;
    if(!bot) return;
    var entries=chatMessages[bot.id]||[];
    if(!entries.length){
      messages.innerHTML='<div class="chat-empty">Start a conversation.</div>';
      return;
    }
    entries.forEach(function(entry){
      var bubble=document.createElement('div');
      bubble.className='chat-message '+entry.role;
      bubble.textContent=entry.text;
      messages.appendChild(bubble);
    });
    messages.scrollTop=messages.scrollHeight;
  }


  function sendChat(e){
    e.preventDefault();
    var bot=activeBot();
    var text=$('chat-input').value.trim();
    if(!bot||!text) return;
    chatMessages[bot.id]=chatMessages[bot.id]||[];
    chatMessages[bot.id].push({role:'user',text:text});
    var count=bot.knowledge.length;
    var reply=count?
      'I have '+count+' knowledge item(s) connected. I can use them to answer your question.':
      'Add knowledge to this bot before I answer questions.';
    chatMessages[bot.id].push({role:'bot',text:reply});
    localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
    $('chat-input').value='';
    renderChat();
  }

  function renderPicked(){
    var ul=$('picked'); ul.innerHTML='';
    pending.forEach(function(f,index){
      var li=document.createElement('li');
      li.className='picked-item';
      var fileInfo=document.createElement('div');
      fileInfo.className='picked-file';
      var fileName=document.createElement('span');
      fileName.textContent=f.name;
      fileName.title=f.name;
      var fileSize=document.createElement('span');
      fileSize.textContent=kb(f.size);
      fileInfo.appendChild(fileName);
      fileInfo.appendChild(fileSize);

      var nameLabel=document.createElement('label');
      nameLabel.className='picked-display-name';
      var nameCaption=document.createElement('span');
      nameCaption.textContent='Display name';
      var nameInput=document.createElement('input');
      nameInput.type='text';
      nameInput.maxLength=255;
      nameInput.value=pendingNames[index]||'';
      nameInput.setAttribute('aria-label','Display name for '+f.name);
      nameInput.addEventListener('input',function(){
        pendingNames[index]=this.value;
      });
      nameLabel.appendChild(nameCaption);
      nameLabel.appendChild(nameInput);
      li.appendChild(fileInfo);
      li.appendChild(nameLabel);
      ul.appendChild(li);
    });
    $('confirm').disabled=pending.length===0;
  }

  function addFiles(list){
    var bad=0;
    Array.prototype.forEach.call(list,function(f){
      if(allowed(f.name)){
        pending.push(f);
        pendingNames.push(f.name.replace(/\.[^.]+$/,''));
      }else bad++;
    });
    showErr(bad?bad+' file(s) skipped. Only PDF, Excel and Word are supported.':'');
    renderPicked();
  }

  function openModal(){pending=[];pendingNames=[];renderPicked();showErr('');$('file').value='';$('modal').classList.remove('hide')}
  function closeModal(){$('modal').classList.add('hide')}

  $('openUp').onclick=openModal;
  $('home-new-bot').onclick=function(){show('ai');openBotModal()};
  $('view-all-docs').onclick=function(){show('know')};
  $('cancel').onclick=closeModal;
  $('modal').addEventListener('click',function(e){if(e.target===this)closeModal()});
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape'){
      closeModal();
      closeBotModal();
    }
  });
  $('drop').onclick=function(){$('file').click()};
  $('file').onchange=function(){addFiles(this.files);this.value=''};
  var drop=$('drop');
  ['dragenter','dragover'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.add('over')})});
  ['dragleave','drop'].forEach(function(ev){drop.addEventListener(ev,function(e){e.preventDefault();drop.classList.remove('over')})});
  drop.addEventListener('drop',function(e){addFiles(e.dataTransfer.files)});

  $('confirm').onclick=function(){
    var btn=$('confirm');
    if(pendingNames.some(function(name){return !name.trim()})){
      showErr('Enter a display name for each document.');
      return;
    }
    btn.disabled=true; btn.textContent='Uploading...';
    var fd=new FormData();
    pending.forEach(function(f,index){
      fd.append('files',f);
      fd.append('display_names',pendingNames[index]);
    });
    fetch('/api/upload',{method:'POST',body:fd})
      .then(function(r){return r.json()})
      .then(function(res){
        btn.textContent='Upload';
        load();
        if(res.errors && res.errors.length){
          pending=[]; pendingNames=[]; renderPicked(); showErr(res.errors.join(' '));
        } else {
          closeModal(); show('know');
        }
      })
      .catch(function(){
        btn.textContent='Upload'; btn.disabled=false;
        showErr('Upload failed. Is the server running?');
      });
  };

  $('new-bot').onclick=openBotModal;
  $('bot-cancel').onclick=closeBotModal;
  $('bot-create').onclick=createBot;
  $('bot-modal').addEventListener('click',function(e){if(e.target===this)closeBotModal()});
  $('bot-name').addEventListener('keydown',function(e){if(e.key==='Enter')createBot()});
  $('bot-search').oninput=renderBots;
  $('bot-sort').onchange=renderBots;
  if($('knowledge-search')) $('knowledge-search').oninput=render;
  $('knowledge-sort').onchange=render;
  window.authUserReady.then(function(user){
    if(!user.authenticated){
      window.location.replace('/signin');
      return;
    }
    window.workspaceUserId=user.id;
    loadBots();
    load();
  }).catch(function(){
    $('count').textContent='Could not verify your account. Refresh the page and try again.';
  });
})();
