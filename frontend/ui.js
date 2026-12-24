/*
 * Extra interface features for Knowledge Studio.
 *
 * The main logic stays in script.js, bot.js, detail.js, auth.js and
 * auth-client.js. script.js and detail.js use window.dialogs from this file
 * for their rename, delete and error messages.
 *
 *  1. Theme: mode and colour      5. Chat: formatting, copy, save, new chat
 *  2. Quick search (Ctrl+K)       6. Document: find, copy text, download
 *  3. Home: greeting, ask box     7. Show / hide password
 *  4. Library: type filter, CSV   8. Dialogs: rename, delete, errors
 */
(function(){
  'use strict';

  var $=function(id){return document.getElementById(id)};
  var all=function(selector){return Array.prototype.slice.call(document.querySelectorAll(selector))};
  var LABELS={pdf:'PDF',excel:'Excel',word:'Word'};
  var QUESTION_KEY='pendingQuestion';

  function el(tag,className,text){
    var node=document.createElement(tag);
    if(className) node.className=className;
    if(text!==undefined) node.textContent=text;
    return node;
  }

  var toastTimer;
  function toast(message,isError){
    var box=$('toast');
    if(!box){
      box=el('div','toast');
      box.id='toast';
      document.body.appendChild(box);
    }
    box.setAttribute('role',isError?'alert':'status');
    box.classList.toggle('error',!!isError);
    box.textContent=message;
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer=setTimeout(function(){box.classList.remove('show')},isError?6000:2600);
  }

  function copyText(text){
    if(!navigator.clipboard){
      toast('Copying needs https or localhost');
      return;
    }
    navigator.clipboard.writeText(text).then(
      function(){toast('Copied')},
      function(){toast('Your browser blocked copying')}
    );
  }

  function download(filename,text,type){
    var url=URL.createObjectURL(new Blob([text],{type:type}));
    var link=el('a');
    link.href=url;
    link.download=filename;
    link.click();
    setTimeout(function(){URL.revokeObjectURL(url)},1000);
  }

  function fetchDocuments(){
    return fetch('/api/documents').then(function(response){
      if(!response.ok) throw new Error('Could not load your documents.');
      return response.json();
    });
  }

  /* ---------- 1. Theme ---------- */
  function currentTheme(){return document.documentElement.getAttribute('data-theme')}
  // To add a colour: add it here, then add its values in style.css (section 1).
  var COLORS=[['blue','Blue'],['teal','Teal'],['green','Green'],['orange','Orange'],['rose','Rose'],['purple','Purple']];
  var MODES=[['light','Light'],['dark','Dark']];

  function currentColor(){return document.documentElement.getAttribute('data-color')||'blue'}
  function saveTheme(attribute,key,value){
    document.documentElement.setAttribute(attribute,value);
    try{localStorage.setItem(key,value)}catch(e){}
    all('#theme-menu input').forEach(function(input){
      input.checked=input.value===(input.name==='theme-mode'?currentTheme():currentColor());
    });
  }
  function setMode(value){saveTheme('data-theme','theme',value)}
  function setColor(value){saveTheme('data-color','themeColor',value)}
  function toggleTheme(){setMode(currentTheme()==='dark'?'light':'dark')}

  function themeChoices(title,name,choices,selected,choose){
    var group=el('fieldset',name);
    group.appendChild(el('legend','',title));
    choices.forEach(function(choice){
      var label=el('label');
      var input=el('input');
      input.type='radio';
      input.name=name;
      input.value=choice[0];
      input.checked=choice[0]===selected;
      input.onchange=function(){choose(choice[0])};
      label.appendChild(input);
      if(name==='theme-color'){
        var swatch=el('i','swatch');
        swatch.setAttribute('data-swatch',choice[0]);
        label.appendChild(swatch);
      }
      label.appendChild(el('span','',choice[1]));
      group.appendChild(label);
    });
    return group;
  }

  if($('appearance')){
    var themeMenu=el('div','theme-menu hide');
    themeMenu.id='theme-menu';
    themeMenu.appendChild(themeChoices('Mode','theme-mode',MODES,currentTheme(),setMode));
    themeMenu.appendChild(themeChoices('Colour','theme-color',COLORS,currentColor(),setColor));
    $('appearance').appendChild(themeMenu);
    $('theme-button').setAttribute('aria-controls','theme-menu');

    var showThemeMenu=function(show){
      themeMenu.classList.toggle('hide',!show);
      $('theme-button').setAttribute('aria-expanded',String(show));
    };
    $('theme-button').onclick=function(){showThemeMenu(themeMenu.classList.contains('hide'))};
    document.addEventListener('click',function(event){
      if(!$('appearance').contains(event.target)) showThemeMenu(false);
    });
    document.addEventListener('keydown',function(event){
      if(event.key!=='Escape'||themeMenu.classList.contains('hide')) return;
      showThemeMenu(false);
      $('theme-button').focus();
    });
  }

  /* Buttons that stand in for another button elsewhere on the page. */
  all('[data-click]').forEach(function(button){
    button.onclick=function(){$(button.getAttribute('data-click')).click()};
  });

  /* ---------- 2. Quick search ---------- */
  var palette,paletteInput,paletteList,paletteItems=[],paletteShown=[],paletteIndex=0;

  function goTo(navId,url){
    // On the home page the sidebar items are buttons that switch the view.
    return function(){
      var nav=$(navId);
      if(nav&&nav.tagName==='BUTTON') nav.click();
      else window.location.href=url;
    };
  }

  function savedBots(){
    try{
      var bots=JSON.parse(localStorage.getItem(window.userStorageKey('aiBots'))||'[]');
      return Array.isArray(bots)?bots:[];
    }catch(e){return []}
  }

  function buildPalette(){
    palette=el('dialog','palette');
    palette.setAttribute('aria-label','Quick search');
    paletteInput=el('input');
    paletteInput.type='search';
    paletteInput.placeholder='Search documents, bots and pages';
    paletteInput.setAttribute('aria-label','Search documents, bots and pages');
    paletteInput.setAttribute('role','combobox');
    paletteInput.setAttribute('aria-expanded','true');
    paletteInput.setAttribute('aria-controls','palette-list');
    paletteList=el('div','palette-list');
    paletteList.id='palette-list';
    paletteList.setAttribute('role','listbox');
    palette.appendChild(paletteInput);
    palette.appendChild(paletteList);
    document.body.appendChild(palette);

    paletteInput.oninput=function(){paletteIndex=0;renderPalette()};
    paletteInput.onkeydown=function(event){
      if(event.key==='ArrowDown'||event.key==='ArrowUp'){
        event.preventDefault();
        if(!paletteShown.length) return;
        var step=event.key==='ArrowDown'?1:-1;
        paletteIndex=(paletteIndex+step+paletteShown.length)%paletteShown.length;
        markPalette();
      }else if(event.key==='Enter'){
        event.preventDefault();
        runPalette(paletteShown[paletteIndex]);
      }
    };
    palette.onclick=function(event){if(event.target===palette) palette.close()};
  }

  function runPalette(item){
    if(!item) return;
    palette.close();
    item.run();
  }

  function markPalette(){
    Array.prototype.forEach.call(paletteList.querySelectorAll('[role=option]'),function(node,index){
      var active=index===paletteIndex;
      node.setAttribute('aria-selected',String(active));
      if(active){
        paletteInput.setAttribute('aria-activedescendant',node.id);
        node.scrollIntoView({block:'nearest'});
      }
    });
  }

  function renderPalette(){
    var query=paletteInput.value.trim().toLowerCase();
    paletteShown=paletteItems.filter(function(item){
      return item.name.toLowerCase().indexOf(query)>-1;
    }).slice(0,40);
    paletteList.innerHTML='';
    paletteShown.forEach(function(item,index){
      var row=el('div','palette-item');
      row.id='palette-item-'+index;
      row.setAttribute('role','option');
      row.appendChild(el('span','palette-name',item.name));
      row.appendChild(el('small','',item.kind));
      row.onclick=function(){runPalette(item)};
      paletteList.appendChild(row);
    });
    if(!paletteShown.length){
      paletteInput.removeAttribute('aria-activedescendant');
      paletteList.appendChild(el('p','palette-empty','Nothing matches that search.'));
    }
    markPalette();
  }

  function openPalette(){
    if(!palette) buildPalette();
    if(palette.open) return;
    paletteItems=[
      {name:'Home',kind:'Page',run:goTo('navHome','/')},
      {name:'AI chat',kind:'Page',run:goTo('navAIChat','/bot/ai-chat')},
      {name:'Knowledge',kind:'Page',run:goTo('navKnow','/#knowledge')},
      {name:'AI bots',kind:'Page',run:goTo('navBot','/#ai')}
    ];
    if($('openUp')) paletteItems.push({name:'Upload document',kind:'Action',run:function(){$('openUp').click()}});
    paletteItems.push({name:'Switch light / dark mode',kind:'Action',run:toggleTheme});
    COLORS.forEach(function(color){
      paletteItems.push({name:color[1]+' theme',kind:'Colour',run:function(){setColor(color[0])}});
    });
    savedBots().forEach(function(bot){
      if(bot.id==='ai-chat') return;
      paletteItems.push({name:String(bot.name),kind:'Bot',run:function(){
        window.location.href='/bot/'+encodeURIComponent(bot.id);
      }});
    });
    paletteInput.value='';
    paletteIndex=0;
    renderPalette();
    palette.showModal();
    fetchDocuments().then(function(docs){
      docs.forEach(function(doc){
        paletteItems.push({name:doc.name,kind:LABELS[doc.type]||doc.type,run:function(){
          window.location.href='/document/'+doc.id;
        }});
      });
      renderPalette();
    }).catch(function(error){toast(error.message)});
  }

  if($('account-menu')){
    all('[data-open-search]').forEach(function(button){button.onclick=openPalette});
    document.addEventListener('keydown',function(event){
      if((event.ctrlKey||event.metaKey)&&!event.shiftKey&&!event.altKey&&event.key.toLowerCase()==='k'){
        event.preventDefault();
        openPalette();
      }
    });
  }

  /* ---------- 3. Home ---------- */
  if($('greeting')){
    var hour=new Date().getHours();
    $('greeting').textContent=hour<12?'Good morning':hour<17?'Good afternoon':'Good evening';
  }
  if($('ask-form')){
    $('ask-form').onsubmit=function(event){
      event.preventDefault();
      var question=$('ask-input').value.trim();
      if(!question){$('ask-input').focus();return}
      sessionStorage.setItem(QUESTION_KEY,question);
      $('navAIChat').click();
    };
  }

  /* ---------- 4. Library ---------- */
  if($('type-filter')){
    var typeFilter='';
    var applyFilter=function(){
      var rows=all('#rows tr'),shown=0;
      rows.forEach(function(row){
        var visible=!typeFilter||!!row.querySelector('.tag.'+typeFilter);
        row.classList.toggle('hide',!visible);
        if(visible) row.cells[0].textContent=++shown;
      });
      $('filter-empty').classList.toggle('hide',!rows.length||shown>0);
    };
    all('#type-filter button').forEach(function(button){
      button.onclick=function(){
        typeFilter=button.getAttribute('data-type');
        all('#type-filter button').forEach(function(other){
          other.setAttribute('aria-pressed',String(other===button));
        });
        applyFilter();
      };
    });
    // script.js redraws the rows after a search, sort, rename or delete.
    new MutationObserver(applyFilter).observe($('rows'),{childList:true});
  }

  if($('export-csv')){
    var csvCell=function(value){
      value=String(value===null||value===undefined?'':value);
      // Stop spreadsheet apps from running a file name as a formula.
      if(/^[=+\-@\t\r]/.test(value)) value="'"+value;
      return '"'+value.replace(/"/g,'""')+'"';
    };
    $('export-csv').onclick=function(){
      fetchDocuments().then(function(docs){
        if(!docs.length){toast('There are no documents to export');return}
        var lines=[['Name','Type','Chunks','Size (bytes)','Uploaded']].concat(docs.map(function(doc){
          return [doc.name,LABELS[doc.type]||doc.type,doc.chunks,doc.size,doc.uploaded_at];
        })).map(function(row){return row.map(csvCell).join(',')});
        download('documents.csv','﻿'+lines.join('\r\n'),'text/csv;charset=utf-8');
      }).catch(function(error){toast(error.message)});
    };
  }

  /* ---------- 5. Chat ---------- */
  // Answers are turned into elements with textContent, never innerHTML, so text
  // from a document or from the AI can not inject code into the page.
  function addInline(parent,text){
    text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s](?:[^*]*[^*\s])?\*)/).forEach(function(part){
      if(/^`[^`]+`$/.test(part)) parent.appendChild(el('code','',part.slice(1,-1)));
      else if(/^\*\*[^*]+\*\*$/.test(part)) parent.appendChild(el('strong','',part.slice(2,-2)));
      else if(/^\*[^*]+\*$/.test(part)) parent.appendChild(el('em','',part.slice(1,-1)));
      else if(part) parent.appendChild(document.createTextNode(part));
    });
  }

  function formatAnswer(text){
    var out=document.createDocumentFragment(),list=null,paragraph=null,code=null;
    text.split(/\r?\n/).forEach(function(line){
      if(/^\s*```/.test(line)){
        if(code){code=null}
        else{
          var pre=el('pre');
          code=el('code');
          pre.appendChild(code);
          out.appendChild(pre);
        }
        list=paragraph=null;
        return;
      }
      if(code){code.textContent+=line+'\n';return}
      if(!line.trim()){paragraph=null;return}

      var heading=line.match(/^\s*#{1,6}\s+(.*)$/);
      var item=line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
      if(heading){
        list=paragraph=null;
        var title=el('p','answer-heading');
        addInline(title,heading[1]);
        out.appendChild(title);
      }else if(item){
        paragraph=null;
        var tag=item[1]?'OL':'UL';
        if(!list||list.tagName!==tag){
          list=el(tag);
          if(item[1]) list.start=Number(item[1]);
          out.appendChild(list);
        }
        var entry=el('li');
        addInline(entry,item[2]);
        list.appendChild(entry);
      }else{
        list=null;
        if(paragraph) paragraph.appendChild(el('br'));
        else{
          paragraph=el('p');
          out.appendChild(paragraph);
        }
        addInline(paragraph,line.trim());
      }
    });
    return out;
  }

  var messages=$('chat-messages');
  if(messages){
    var transcript=[];
    var decorateChat=function(){
      transcript=[];
      var waiting=false;
      Array.prototype.forEach.call(messages.querySelectorAll('.chat-message'),function(bubble){
        var fromBot=bubble.classList.contains('bot');
        if(!('raw' in bubble.dataset)){
          var raw=bubble.dataset.raw=bubble.textContent;
          if(fromBot&&raw==='Thinking...'){
            bubble.classList.add('thinking');
          }else if(fromBot){
            bubble.textContent='';
            bubble.appendChild(formatAnswer(raw));
            var copy=el('button','copy-answer','Copy');
            copy.type='button';
            copy.onclick=function(){copyText(raw)};
            bubble.appendChild(copy);
          }
        }
        if(bubble.classList.contains('thinking')) waiting=true;
        else transcript.push({who:fromBot?$('chat-bot-name').textContent:'You',text:bubble.dataset.raw});
      });
      $('chat-export').disabled=waiting||!transcript.length;
      $('chat-new').disabled=waiting||!transcript.length;
      if(transcript.length) messages.scrollTop=messages.scrollHeight;
    };
    // bot.js redraws the whole conversation each time a message changes.
    new MutationObserver(decorateChat).observe(messages,{childList:true});

    $('chat-export').onclick=function(){
      var name=$('chat-bot-name').textContent;
      download(
        name.replace(/[^\w -]+/g,'').trim().replace(/\s+/g,'-').toLowerCase()+'-chat.txt',
        transcript.map(function(entry){return entry.who+':\n'+entry.text}).join('\n\n'),
        'text/plain;charset=utf-8'
      );
    };
    // bot.js already clears the conversation whenever the page is left.
    $('chat-new').onclick=function(){window.location.reload()};

    if($('navBot')&&!/\/ai-chat\/?$/.test(window.location.pathname)) $('navBot').classList.add('active');

    // Send the question typed on the home page once bot.js has drawn the chat.
    var question=sessionStorage.getItem(QUESTION_KEY);
    sessionStorage.removeItem(QUESTION_KEY);
    if(question){
      var waitForChat=new MutationObserver(function(){
        if(!messages.querySelector('.ai-welcome')) return;
        waitForChat.disconnect();
        $('chat-input').value=question;
        $('chat-form').requestSubmit();
      });
      waitForChat.observe(messages,{childList:true});
    }
  }

  /* ---------- 6. Document page ---------- */
  if($('chunk-search')){
    var chunkTexts=function(){return all('#chunk-list .chunk-text')};

    $('chunk-search').oninput=function(){
      var query=this.value.trim(),matches=0;
      if(query&&$('chunk-toggle').getAttribute('aria-expanded')!=='true') $('chunk-toggle').click();
      var pattern=query?new RegExp('('+query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+')','gi'):null;
      chunkTexts().forEach(function(node){
        var text=node.textContent;
        var parts=pattern?text.split(pattern):[text];
        node.textContent='';
        parts.forEach(function(part,index){
          // split() with a capture group puts every match at an odd position.
          node.appendChild(index%2?el('mark','',part):document.createTextNode(part));
        });
        matches+=(parts.length-1)/2;
        node.parentNode.classList.toggle('hide',!!query&&parts.length===1);
      });
      $('chunk-matches').textContent=query?(matches||'No')+(matches===1?' match':' matches'):'';
    };

    $('copy-text').onclick=function(){
      copyText(chunkTexts().map(function(node){return node.textContent}).join('\n\n'));
    };

    // detail.js reveals #details after the document has loaded.
    new MutationObserver(function(){
      if($('document-type').textContent!=='PDF') return;
      var id=window.location.pathname.split('/').filter(Boolean).pop();
      $('download-document').href='/api/documents/'+encodeURIComponent(id)+'/file?download=1';
      $('download-document').classList.remove('hide');
    }).observe($('details'),{attributes:true,attributeFilter:['class']});
  }

  /* ---------- 7. Show / hide password ---------- */
  all('[data-toggle-password]').forEach(function(button){
    var input=$(button.getAttribute('data-toggle-password'));
    button.hidden=false;
    button.onclick=function(){
      var show=input.type==='password';
      input.type=show?'text':'password';
      button.textContent=show?'Hide':'Show';
      button.setAttribute('aria-label',show?'Hide password':'Show password');
    };
  });

  /* ---------- 8. Dialogs ---------- */
  // Shows one dialog and returns a promise with the result of getValue(),
  // or null when the user cancels or presses Escape.
  function openDialog(options,body,focusOn,getValue){
    return new Promise(function(resolve){
      var result=null;
      var dialog=el('dialog','modal ask-dialog');
      var form=el('form');
      var title=el('h3','',options.title);
      title.id='ask-dialog-title';
      dialog.setAttribute('aria-labelledby',title.id);
      form.noValidate=true;
      form.appendChild(title);
      form.appendChild(body);

      var actions=el('div','actions');
      var cancel=el('button','btn ghost','Cancel');
      cancel.type='button';
      cancel.onclick=function(){dialog.close()};
      actions.appendChild(cancel);
      actions.appendChild(el('button','btn'+(options.danger?' danger-fill':''),options.action));
      form.appendChild(actions);
      dialog.appendChild(form);

      form.onsubmit=function(event){
        event.preventDefault();
        var value=getValue();
        if(value===null) return;
        result=value;
        dialog.close();
      };
      dialog.onclose=function(){
        dialog.remove();
        resolve(result);
      };
      document.body.appendChild(dialog);
      dialog.showModal();
      (focusOn||cancel).focus();
      if(focusOn) focusOn.select();
    });
  }

  window.dialogs={
    // Gives the trimmed text, or null if cancelled.
    askText:function(options){
      var body=el('div');
      var label=el('label','bot-name-label',options.label);
      var input=el('input','bot-name-input');
      var error=el('p','err hide',options.label+' is required.');
      input.type='text';
      input.id='ask-dialog-input';
      label.htmlFor=input.id;
      input.maxLength=options.maxLength;
      input.value=options.value;
      error.setAttribute('role','alert');
      body.appendChild(label);
      body.appendChild(input);
      body.appendChild(error);
      return openDialog({title:options.title,action:'Save'},body,input,function(){
        var value=input.value.trim();
        error.classList.toggle('hide',!!value);
        if(!value) input.focus();
        return value||null;
      });
    },
    // Gives true, or null if cancelled. Cancel has the focus, so pressing
    // Enter by mistake does not delete anything.
    askDelete:function(options){
      return openDialog({title:options.title,action:'Delete',danger:true},
        el('p','sub ask-message',options.message),null,function(){return true});
    },
    showError:function(message){toast(message,true)}
  };
})();
