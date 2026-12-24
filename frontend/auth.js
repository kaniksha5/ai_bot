(function(){
  var form=document.getElementById('auth-form');
  var error=document.getElementById('auth-error');
  var button=document.getElementById('auth-submit');
  var email=document.getElementById('email');
  var password=document.getElementById('password');
  var confirmPassword=document.getElementById('confirm-password');
  var isSignup=!!confirmPassword;

  function showError(message){
    error.textContent=message;
    error.classList.toggle('hide',!message);
  }

  window.authUserReady.then(function(user){
    if(user.authenticated) window.location.replace('/');
  }).catch(function(){
    showError('Could not connect securely. Refresh the page and try again.');
  });

  form.addEventListener('submit',function(event){
    event.preventDefault();
    showError('');
    var emailValue=email.value.trim();
    var passwordValue=password.value;
    if(!emailValue||!passwordValue){
      showError('Enter your email and password.');
      return;
    }
    if(isSignup&&passwordValue.length<8){
      showError('Use a password with at least 8 characters.');
      password.focus();
      return;
    }
    if(isSignup&&passwordValue!==confirmPassword.value){
      showError('Your passwords do not match.');
      confirmPassword.focus();
      return;
    }

    button.disabled=true;
    button.textContent=isSignup?'Creating account…':'Signing in…';
    fetch(isSignup?'/api/auth/signup':'/api/auth/signin',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({email:emailValue,password:passwordValue})
    }).then(function(response){
      return response.json().then(function(data){
        if(!response.ok) throw new Error(data.error||'Authentication failed.');
        return data;
      });
    }).then(function(data){
      window.setAuthCsrfToken(data.csrf_token);
      window.location.replace('/');
    }).catch(function(requestError){
      showError(requestError.message||'Could not connect to the server.');
      button.disabled=false;
      button.innerHTML=(isSignup?'Create account':'Sign in')+' <span aria-hidden="true">→</span>';
    });
  });
})();
