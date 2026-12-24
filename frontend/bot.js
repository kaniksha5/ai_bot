(function(){
  var id=window.location.pathname.split('/').filter(Boolean).pop();
  var bot=null, docs=[], chatMessages={};
  var pendingKnowledge=[];
  var LABELS={pdf:'PDF',excel:'Excel',word:'Word'};
  var $=function(value){return document.getElementById(value)};
  var storageKey=function(name){return window.userStorageKey(name)};
  $('navAIChat').classList.toggle('active',id==='ai-chat');

  function esc(value){
    return String(value).replace(/[&<>"]/g,function(character){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[character];
    });
  }

  function formatSize(value){
    value=Number(value||0);
    if(value<1024) return value+' B';
    if(value<1048576) return (value/1024).toFixed(1)+' KB';
    if(value<1073741824) return (value/1048576).toFixed(2)+' MB';
    return (value/1073741824).toFixed(2)+' GB';
  }

  function loadSaved(){
    try{
      var saved=JSON.parse(localStorage.getItem(storageKey('aiBots'))||'[]');
      bot=saved.find(function(item){return String(item.id)===String(id)});
    }catch(e){
      bot=null;
    }
    if(!bot){
      try{
        var selected=JSON.parse(sessionStorage.getItem(storageKey('selectedBot'))||'null');
        if(selected && String(selected.id)===String(id)) bot=selected;
      }catch(e){
        bot=null;
      }
    }

    try{
      chatMessages=JSON.parse(localStorage.getItem(storageKey('aiBotMessages'))||'{}');
    }catch(e){
      chatMessages={};
    }
  }

  function clearChat(){
    delete chatMessages[id];
    localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
  }

  function saveBot(){
    var saved=JSON.parse(localStorage.getItem(storageKey('aiBots'))||'[]');
    var index=saved.findIndex(function(item){return item.id===bot.id});
    if(index>-1) saved[index]=bot;
    localStorage.setItem(storageKey('aiBots'),JSON.stringify(saved));
  }

  function knowledgeChanged(){
    if(pendingKnowledge.length!==bot.knowledge.length) return true;
    return pendingKnowledge.some(function(id){return bot.knowledge.indexOf(id)<0});
  }

  function updateAddButton(){
    if(bot.allKnowledge){
      $('knowledge-add').classList.add('hide');
      $('knowledge-add').disabled=true;
      $('source-count').textContent=docs.length+' source'+(docs.length===1?'':'s');
      $('chat-bot-status').textContent='Connected to all knowledge sources';
      return;
    }
    $('knowledge-add').classList.remove('hide');
    $('knowledge-add').disabled=!knowledgeChanged();
    $('source-count').textContent=bot.knowledge.length+' source'+(bot.knowledge.length===1?'':'s');
    $('chat-bot-status').textContent=bot.knowledge.length?
      bot.knowledge.length+' knowledge source'+(bot.knowledge.length===1?'':'s')+' connected':
      'No knowledge sources selected';
  }

  function renderKnowledge(){
    var list=$('knowledge-list');
    list.innerHTML='';
    docs.forEach(function(doc){
      var label=document.createElement('label');
      label.className='knowledge-item';
      var checked=pendingKnowledge.indexOf(doc.id)>-1;
      label.innerHTML='<input type="checkbox" value="'+doc.id+'" '+(checked?'checked':'')+(bot.allKnowledge?' disabled':'')+'><span><strong>'+esc(doc.name)+'</strong><small>'+LABELS[doc.type]+' · '+formatSize(doc.size)+'</small></span>';
      if(!bot.allKnowledge){
        label.querySelector('input').onchange=function(){
          if(this.checked){
            if(pendingKnowledge.indexOf(doc.id)<0) pendingKnowledge.push(doc.id);
          }else{
            pendingKnowledge=pendingKnowledge.filter(function(value){return value!==doc.id});
          }
          updateAddButton();
        }
      }
      list.appendChild(label);
    });
    if(!docs.length) list.innerHTML='<div class="knowledge-empty">No uploaded documents available.</div>';
    updateAddButton();
    var selected=docs.filter(function(doc){return bot.knowledge.indexOf(doc.id)>-1});
    $('selected-knowledge').classList.toggle('hide',bot.allKnowledge);
    $('selected-knowledge').innerHTML=selected.length?
      '<h3>Selected knowledge</h3>'+selected.map(function(doc){return '<div class="selected-item">'+esc(doc.name)+'<span>'+LABELS[doc.type]+'</span></div>'}).join(''):
      '<div class="knowledge-empty">No knowledge selected.</div>';
  }

  function addKnowledge(){
    if(bot.allKnowledge) return;
    if(!knowledgeChanged()) return;
    bot.knowledge=pendingKnowledge.slice();
    saveBot();
    pendingKnowledge=bot.knowledge.slice();
    renderKnowledge();
  }

  function renderChat(){
    var messages=$('chat-messages');
    messages.innerHTML='';
    var entries=chatMessages[bot.id]||[];
    if(!entries.length){
      messages.innerHTML=
        '<div class="ai-welcome">'+
          '<div class="welcome-orb" aria-hidden="true"><span></span></div>'+
          '<p class="panel-kicker">Your knowledge, in conversation</p>'+
          '<h2>What would you like to discover?</h2>'+
          '<p>Ask a question. I will use '+(bot.allKnowledge?'all documents in your knowledge base':'your selected documents')+' when relevant, and can answer general questions too.</p>'+
          '<div class="prompt-suggestions">'+
            '<button type="button" data-prompt="Summarize the key points">Summarize the key points <span>→</span></button>'+
            '<button type="button" data-prompt="What are the most important facts?">Find important facts <span>→</span></button>'+
            '<button type="button" data-prompt="What questions can I ask from this knowledge?">Explore this knowledge <span>→</span></button>'+
          '</div>'+
        '</div>';
      bindSuggestions();
      return;
    }
    entries.forEach(function(entry){
      var row=document.createElement('div');
      row.className='chat-message-row '+entry.role;
      if(entry.role==='bot'){
        var avatar=document.createElement('div');
        avatar.className='message-avatar';
        avatar.textContent='✦';
        row.appendChild(avatar);
      }
      var bubble=document.createElement('div');
      bubble.className='chat-message '+entry.role;
      bubble.textContent=entry.text;
      row.appendChild(bubble);
      messages.appendChild(row);
    });
    messages.scrollTop=messages.scrollHeight;
  }

  function bindSuggestions(){
    Array.prototype.forEach.call(
      $('chat-messages').querySelectorAll('[data-prompt]'),
      function(button){
        button.onclick=function(){
          $('chat-input').value=button.getAttribute('data-prompt');
          submitQuestion(button.getAttribute('data-prompt'));
        };
      }
    );
  }

  function submitQuestion(text){
    text=text.trim();
    if(!text) return;
    chatMessages[bot.id]=chatMessages[bot.id]||[];
    chatMessages[bot.id].push({role:'user',text:text});
    chatMessages[bot.id].push({role:'bot',text:'Thinking...'});
    $('chat-input').value='';
    localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
    renderChat();

    fetch('/api/chat',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({
        question:text,
        document_ids:bot.knowledge,
        all_knowledge:bot.allKnowledge===true
      })
    })
      .then(function(response){
        return response.json().then(function(data){
          if(!response.ok) throw new Error(data.error||'The chatbot request failed.');
          return data;
        });
      })
      .then(function(data){
        chatMessages[bot.id][chatMessages[bot.id].length-1]={role:'bot',text:data.answer};
        localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
        renderChat();
      })
      .catch(function(error){
        chatMessages[bot.id][chatMessages[bot.id].length-1]={role:'bot',text:error.message};
        localStorage.setItem(storageKey('aiBotMessages'),JSON.stringify(chatMessages));
        renderChat();
      });
  }

  function sendChat(e){
    e.preventDefault();
    submitQuestion($('chat-input').value);
  }

  function initialize(){
    loadSaved();
    if(!bot){
      $('bot-error').textContent='Bot not found.';
      $('bot-error').classList.remove('hide');
      return;
    }
    if(!Array.isArray(bot.knowledge)) bot.knowledge=[];
    bot.knowledge=bot.knowledge.map(function(value){return Number(value)});
    $('bot-page-name').textContent=bot.name;
    document.title=bot.name+' - Bot Workspace';
    $('bot-page-status').textContent='Knowledge and chat workspace';
    $('chat-bot-name').textContent=bot.name;
    $('chat-form').onsubmit=sendChat;
    $('chat-input').addEventListener('keydown',function(e){
      if(e.key==='Enter'&&!e.shiftKey){
        e.preventDefault();
        submitQuestion(this.value);
      }
    });
    $('knowledge-add').onclick=addKnowledge;
    window.addEventListener('pagehide',clearChat);
    window.addEventListener('beforeunload',clearChat);
    pendingKnowledge=bot.knowledge.slice();
    fetch('/api/documents')
      .then(function(response){
        if(!response.ok) throw new Error('Unable to load uploaded documents.');
        return response.json();
      })
      .then(function(data){
        docs=data;
        var documentIds=docs.map(function(doc){return Number(doc.id)});
        bot.knowledge=bot.allKnowledge?
          documentIds:
          bot.knowledge.filter(function(id){return documentIds.indexOf(Number(id))>-1});
        pendingKnowledge=bot.knowledge.slice();
        saveBot();
        $('bot-page-status').textContent=bot.allKnowledge?
          'Answers from all documents in your knowledge base':
          'Knowledge and chat workspace';
        renderKnowledge();
        renderChat();
      })
      .catch(function(){
        $('bot-error').textContent='Unable to load uploaded documents.';
        $('bot-error').classList.remove('hide');
      });
  }

  window.authUserReady.then(function(user){
    if(!user.authenticated){
      window.location.replace('/signin');
      return;
    }
    window.workspaceUserId=user.id;
    initialize();
  }).catch(function(){
    $('bot-error').textContent='Could not verify your account. Refresh the page and try again.';
    $('bot-error').classList.remove('hide');
  });
})();
