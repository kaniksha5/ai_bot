(function(){
  var nativeFetch=window.fetch.bind(window);
  var csrfToken='';
  var workspacePage=!document.body.classList.contains('auth-page');
  if(workspacePage) document.body.classList.add('auth-pending');
  function refreshCsrfToken(){
    return nativeFetch('/api/auth/csrf')
      .then(function(response){
        if(!response.ok) throw new Error('Could not initialize a secure session.');
        return response.json();
      })
      .then(function(data){csrfToken=data.csrf_token;});
  }
  var csrfReady=refreshCsrfToken();

  window.setAuthCsrfToken=function(token){csrfToken=token||''};
  window.authUserReady=csrfReady.then(function(){
    return nativeFetch('/api/auth/me').then(function(response){
      if(!response.ok) throw new Error('Could not verify the current session.');
      return response.json();
    });
  }).then(function(user){
    if(workspacePage) document.body.classList.remove('auth-pending');
    if(!user.authenticated) return user;
    window.workspaceUserId=user.id;
    [['aiBots',localStorage],['aiBotMessages',localStorage],['selectedBot',sessionStorage]]
      .forEach(function(entry){
        var oldValue=entry[1].getItem(entry[0]);
        var userKey=entry[0]+':'+user.id;
        if(oldValue!==null){
          if(entry[1].getItem(userKey)===null) entry[1].setItem(userKey,oldValue);
          entry[1].removeItem(entry[0]);
        }
      });

    var accountTrigger=document.getElementById('account-trigger');
    if(accountTrigger){
      var email=user.email||'';
      var username=(email.split('@')[0]||email)
        .replace(/[._+-]+/g,' ')
        .replace(/\b\w/g,function(character){return character.toUpperCase()});
      var initials=username.split(/\s+/).filter(Boolean).slice(0,2)
        .map(function(part){return part.charAt(0)}).join('').toUpperCase();
      document.getElementById('account-name').textContent=username||'Your account';
      document.getElementById('account-email').textContent=email;
      document.getElementById('account-popover-name').textContent=username||'Your account';
      document.getElementById('account-popover-email').textContent=email;
      document.getElementById('account-avatar').textContent=initials||'?';
      accountTrigger.setAttribute('aria-label','Profile menu for '+(username||email));

      var accountMenu=document.getElementById('account-menu');
      var accountPopover=document.getElementById('account-popover');
      var accountError=document.getElementById('account-error');
      var signOut=document.getElementById('account-signout');
      function closeAccountMenu(){
        accountPopover.classList.add('hide');
        accountTrigger.setAttribute('aria-expanded','false');
      }
      accountTrigger.addEventListener('click',function(){
        var isOpen=!accountPopover.classList.contains('hide');
        accountPopover.classList.toggle('hide',isOpen);
        accountTrigger.setAttribute('aria-expanded',String(!isOpen));
      });
      document.addEventListener('click',function(event){
        if(!accountMenu.contains(event.target)) closeAccountMenu();
      });
      document.addEventListener('keydown',function(event){
        if(event.key==='Escape') closeAccountMenu();
      });
      signOut.addEventListener('click',function(){
        signOut.disabled=true;
        accountError.classList.add('hide');
        fetch('/api/auth/signout',{method:'POST'})
          .then(function(response){
            if(!response.ok) throw new Error('Could not sign out. Please try again.');
            window.location.replace('/signin');
          })
          .catch(function(error){
            accountError.textContent=error.message;
            accountError.classList.remove('hide');
            signOut.disabled=false;
          });
      });
    }
    return user;
  });
  window.authUserReady.catch(function(){
    if(workspacePage) document.body.classList.remove('auth-pending');
  });
  window.userStorageKey=function(key){
    return key+':'+(window.workspaceUserId||'unavailable');
  };

  window.fetch=function(input,init){
    init=init||{};
    var method=(init.method|| (input instanceof Request?input.method:'GET')).toUpperCase();
    if(['GET','HEAD','OPTIONS'].indexOf(method)>-1) return nativeFetch(input,init);
    return csrfReady.then(refreshCsrfToken).then(function(){
      var headers=new Headers(init.headers||(input instanceof Request?input.headers:undefined));
      headers.set('X-CSRF-Token',csrfToken);
      var options={};
      Object.keys(init).forEach(function(key){options[key]=init[key]});
      options.headers=headers;
      return nativeFetch(input,options);
    }).then(function(response){
      var requestUrl=typeof input==='string'?input:input.url;
      if(response.ok&&/\/api\/auth\/(signin|signup)$/.test(requestUrl)){
        return response.clone().json().then(function(data){
          window.setAuthCsrfToken(data.csrf_token);
          return response;
        });
      }
      if(response.status===401&&requestUrl.indexOf('/api/auth/')!==0){
        window.location.href='/signin';
      }
      return response;
    });
  };
})();
