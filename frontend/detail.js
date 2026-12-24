(function(){
  var id=window.location.pathname.split('/').filter(Boolean).pop();
  var status=document.getElementById('document-status');
  var details=document.getElementById('details');
  var detailActions=document.getElementById('detail-actions');
  var error=document.getElementById('error');
  var chunkToggle=document.getElementById('chunk-toggle');
  var chunkList=document.getElementById('chunk-list');
  var chunkPlaceholder=document.getElementById('chunk-placeholder');
  var editButton=document.getElementById('edit-document');
  var deleteButton=document.getElementById('delete-document');
  var pdfSection=document.getElementById('pdf-section');
  var pdfFrame=document.getElementById('pdf-frame');
  var viewPdfButton=document.getElementById('view-pdf');
  var pdfOverlay=document.getElementById('pdf-overlay');
  var pdfOverlayFrame=document.getElementById('pdf-overlay-frame');
  var wordOverlayText=document.getElementById('word-overlay-text');
  var pdfOverlayTitle=document.getElementById('pdf-overlay-title');
  var pdfClose=document.getElementById('pdf-close');
  var labels={pdf:'PDF',excel:'Excel',word:'Word'};

  function formatSize(n){
    n=Number(n||0);
    if(n<1024) return n+' B';
    if(n<1048576) return (n/1024).toFixed(1)+' KB';
    if(n<1073741824) return (n/1048576).toFixed(2)+' MB';
    return (n/1073741824).toFixed(2)+' GB';
  }

  function formatTime(value){
    if(!value) return '—';
    var date=new Date(value.replace(' ','T')+'Z');
    if(isNaN(date.getTime())) return '—';
    return date.toLocaleString([],{
      year:'numeric',month:'short',day:'numeric',
      hour:'numeric',minute:'2-digit'
    });
  }

  function formatClock(value){
    if(!value) return '';
    var date=new Date(value.replace(' ','T')+'Z');
    if(isNaN(date.getTime())) return '';
    return date.toLocaleTimeString([],{
      hour:'numeric',minute:'2-digit'
    });
  }

  function showError(message){
    status.textContent='Unable to load document';
    error.textContent=message;
    error.classList.remove('hide');
  }

  function renameDocument(currentName, onRenamed){
    window.dialogs.askText({title:'Rename document',label:'Document name',value:currentName,maxLength:255}).then(function(name){
      if(name===null) return;
      return fetch('/api/documents/'+encodeURIComponent(id),{
        method:'PATCH',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:name})
      }).then(function(response){
        return response.json().then(function(data){
          if(!response.ok) throw new Error(data.error||'Rename failed.');
        });
      }).then(function(){
        document.getElementById('document-name').textContent=name;
        document.title=name+' - Document Details';
        onRenamed(name);
      });
    }).catch(function(e){window.dialogs.showError(e.message)});
  }

  function deleteDocument(currentName){
    window.dialogs.askDelete({title:'Delete document?',message:'"'+currentName+'" will be removed. This cannot be undone.'}).then(function(confirmed){
      if(!confirmed) return;
      return fetch('/api/documents/'+encodeURIComponent(id),{method:'DELETE'})
        .then(function(response){
          return response.json().then(function(data){
            if(!response.ok) throw new Error(data.error||'Delete failed.');
          });
        }).then(function(){
          window.location.href='/#knowledge';
        });
    }).catch(function(e){window.dialogs.showError(e.message)});
  }

  // Cells are added with textContent so spreadsheet text can not run as code.
  function showSheets(container,sheets){
    container.textContent='';
    sheets.forEach(function(sheet){
      var section=document.createElement('section');
      section.className='sheet';
      var title=document.createElement('h3');
      title.textContent=sheet.name;
      section.appendChild(title);
      if(!sheet.rows.length){
        var empty=document.createElement('p');
        empty.textContent='This sheet is empty.';
        section.appendChild(empty);
      }else{
        var scroll=document.createElement('div');
        scroll.className='sheet-scroll';
        var table=document.createElement('table');
        sheet.rows.forEach(function(row,index){
          var tr=table.insertRow();
          row.forEach(function(value){
            var cell=document.createElement(index?'td':'th');
            cell.textContent=value;
            tr.appendChild(cell);
          });
        });
        scroll.appendChild(table);
        section.appendChild(scroll);
      }
      if(sheet.truncated){
        var note=document.createElement('p');
        note.textContent='Only the first part of this sheet is shown.';
        section.appendChild(note);
      }
      container.appendChild(section);
    });
  }

  fetch('/api/documents/'+encodeURIComponent(id))
    .then(function(response){
      return response.json().then(function(data){
        if(!response.ok) throw new Error(data.error||'Unable to load document.');
        return data;
      });
    })
    .then(function(documentData){
      document.getElementById('document-name').textContent=documentData.name;
      document.title=documentData.name+' - Document Details';
      status.textContent='Document details and extracted text';
      document.getElementById('document-type').textContent=labels[documentData.type]||documentData.type;
      document.getElementById('document-size').textContent=formatSize(documentData.size);
      document.getElementById('document-uploaded').textContent=formatTime(documentData.uploaded_at);
      document.getElementById('document-chunks').textContent=documentData.chunks;
      editButton.onclick=function(){
        renameDocument(documentData.name,function(name){
          documentData.name=name;
        });
      };
      deleteButton.onclick=function(){deleteDocument(documentData.name)};

      if(documentData.type==='pdf'||documentData.type==='word'||documentData.type==='excel'){
        var fileUrl='/api/documents/'+encodeURIComponent(id)+'/file';
        var badge=document.querySelector('.pdf-badge');
        badge.textContent=labels[documentData.type];
        badge.classList.toggle('word',documentData.type==='word');
        badge.classList.toggle('excel',documentData.type==='excel');
        document.getElementById('pdf-name').textContent=documentData.name;
        document.getElementById('pdf-details').textContent=labels[documentData.type]+' · '+formatSize(documentData.size);
        document.getElementById('pdf-time').textContent=formatClock(documentData.uploaded_at);
        pdfSection.classList.remove('hide');

        if(documentData.type==='pdf'){
          pdfFrame.src=fileUrl+'#toolbar=0&navpanes=0&scrollbar=0&view=FitH';
          pdfFrame.classList.remove('hide');
          pdfSection.classList.remove('document-only');
        }else{
          pdfSection.classList.add('document-only');
        }

        viewPdfButton.onclick=function(){
          pdfOverlayTitle.textContent=documentData.name;
          if(documentData.type==='pdf'){
            pdfOverlayFrame.src=fileUrl;
            pdfOverlayFrame.classList.remove('hide');
            wordOverlayText.classList.add('hide');
          }else{
            pdfOverlayFrame.src='';
            pdfOverlayFrame.classList.add('hide');
            wordOverlayText.classList.remove('hide');
            wordOverlayText.textContent='Loading formatted document...';
            var isExcel=documentData.type==='excel';
            fetch('/api/documents/'+encodeURIComponent(id)+(isExcel?'/excel':'/word'))
              .then(function(response){
                return response.json().then(function(data){
                  if(!response.ok) throw new Error(data.error||'Could not load the document.');
                  return data;
                });
              })
              .then(function(data){
                if(isExcel) showSheets(wordOverlayText,data.sheets);
                else wordOverlayText.innerHTML=data.html;
              })
              .catch(function(e){
                wordOverlayText.textContent=e.message;
              });
          }
          pdfOverlay.classList.remove('hide');
          document.body.classList.add('pdf-open');
        };
      }

      pdfClose.onclick=function(){
        pdfOverlay.classList.add('hide');
        pdfOverlayFrame.src='';
        wordOverlayText.classList.add('hide');
        document.body.classList.remove('pdf-open');
      };
      pdfOverlay.addEventListener('click',function(e){
        if(e.target===pdfOverlay) pdfClose.click();
      });
      document.addEventListener('keydown',function(e){
        if(e.key==='Escape' && !pdfOverlay.classList.contains('hide')) pdfClose.click();
      });

      documentData.chunk_list.forEach(function(chunk){
        var card=document.createElement('article');
        card.className='chunk';
        var heading=document.createElement('h3');
        heading.textContent='Chunk '+(chunk.index+1);
        var text=document.createElement('p');
        text.className='chunk-text';
        text.textContent=chunk.text;
        card.appendChild(heading);
        card.appendChild(text);
        chunkList.appendChild(card);
      });
      chunkToggle.onclick=function(){
        var expanded=chunkToggle.getAttribute('aria-expanded')==='true';
        chunkToggle.setAttribute('aria-expanded',String(!expanded));
        chunkList.classList.toggle('hide',expanded);
        chunkPlaceholder.classList.toggle('hide',!expanded);
        chunkToggle.querySelector('small').textContent=expanded?'Click to view all chunks':'Click to hide chunks';
      };
      details.classList.remove('hide');
      detailActions.classList.remove('hide');
    })
    .catch(function(e){showError(e.message)});
})();
