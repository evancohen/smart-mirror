/* global $, io */

$(function () {

	// global vars
	var pos = window.location.pathname.substr(window.location.pathname.lastIndexOf("/") + 1)
	// socket.io v4 client (served by the server at /socket.io/socket.io.js)
	// The password or PIN is never stored. Signing in gets a session token for this tab.
	// If "Remember this device" was chosen, a separate device token is kept in this browser.
	localStorage.removeItem('mirror-pin')
	function readPinFromAddress() {
		var pinMatch = /[#&]pin=(\w+)/.exec(window.location.hash)
		if (!pinMatch) {
			return ''
		}
		window.history.replaceState(null, '', window.location.pathname + window.location.search)
		return pinMatch[1]
	}
	var pendingCredential = readPinFromAddress()
	if (pendingCredential && localStorage.getItem('mirror-device')) {
		// A remembered device is already signed in, so the QR code is not needed.
		pendingCredential = ''
	}
	var pendingRemember = false
	var unlocked = false
	var remembered = false
	function hasCredentials() {
		return !!(pendingCredential || sessionStorage.getItem('mirror-session') || localStorage.getItem('mirror-device'))
	}
	var socket = io({
		auth: function (cb) {
			if (pendingCredential) {
				cb({ credential: pendingCredential, remember: pendingRemember })
			} else if (sessionStorage.getItem('mirror-session')) {
				cb({ session: sessionStorage.getItem('mirror-session') })
			} else if (localStorage.getItem('mirror-device')) {
				cb({ device: localStorage.getItem('mirror-device') })
			} else {
				cb({})
			}
		},
		autoConnect: hasCredentials(),
		transports: ['websocket', 'polling'],
		reconnection: true
	})
	var $connectionBar = $('#connection-bar')
	var $connectionText = $('#connection-text')
	var $navBar = $('#navbar-placeHolder')
	var $pageContent = $('body > .container').hide()
	var $pairing = $('<div class="container" id="pairing" style="display:none">' +
		'<div class="row"><div class="col-md-6 col-md-offset-3">' +
		'<h2>Connect to your Smart Mirror</h2>' +
		'<p class="lead">Enter your remote password, or use the PIN shown on the mirror.</p>' +
		'<form id="pin-form" class="pin-form">' +
		'<input type="text" name="username" value="smart-mirror" autocomplete="username" style="display:none" aria-hidden="true" tabindex="-1">' +
		'<div class="form-group"><label for="pin-box">Password or PIN</label>' +
		'<input type="password" id="pin-box" name="password" class="input-lg form-control" placeholder="Enter your password or the PIN from the mirror" autocomplete="current-password" autocapitalize="none" spellcheck="false"></div>' +
		'<div class="checkbox"><label><input type="checkbox" id="remember-device"> Remember this device for 30 days</label></div>' +
		'<p id="pin-notice" class="alert alert-info" style="display:none">Your session has ended. Sign in again to continue.</p>' +
		'<p id="pin-error" class="alert alert-danger" style="display:none"></p>' +
		'<button type="submit" class="btn btn-primary btn-lg btn-block">Connect</button>' +
		'</form>' +
		'<div class="pin-form">' +
		'<button id="show-qr" type="button" class="btn btn-default btn-block">Show QR code and PIN on the mirror</button>' +
		'<p id="show-qr-status" class="text-muted" style="display:none"></p>' +
		'</div></div></div></div>')
	$pageContent.before($pairing)

	function updateLock() {
		$('#lock-remote').toggle(unlocked).attr('title', remembered ? 'Lock and forget this device' : 'Lock the remote')
	}

	$.get('nav.html', function (data) {
		$navBar.html(data)
		updateLock()
	})

	function showPairing(message, detail) {
		unlocked = false
		remembered = false
		pendingCredential = ''
		pendingRemember = false
		sessionStorage.removeItem('mirror-session')
		updateLock()
		$('#result').html('<h1 class="text-center">Loading...</h1>')
		$('#remote-access').remove()
		$('#outMsg').empty()
		$('#out').hide()
		$('#pin-box').val('')
		$('#remember-device').prop('checked', false)
		$('#show-qr-status').hide()
		$pageContent.hide()
		$pairing.show()
		$('#pin-error').text(detail || 'That password or PIN was not accepted. Please try again.').toggle(message === 'wrong')
		$('#pin-notice').toggle(message === 'ended')
		$connectionBar.removeClass('connected').addClass('disconnected')
		$connectionText.text('Sign-in required')
	}

	if (!hasCredentials()) {
		showPairing()
	}

	function reconnect() {
		socket.disconnect()
		$connectionBar.removeClass('connected disconnected')
		$connectionText.text('Connecting...')
		socket.connect()
	}

	function connectWithCredential(credential, remember) {
		pendingCredential = credential
		pendingRemember = !!remember
		sessionStorage.removeItem('mirror-session')
		$('#pin-error, #pin-notice').hide()
		reconnect()
	}

	function sessionLost() {
		sessionStorage.removeItem('mirror-session')
		if (localStorage.getItem('mirror-device')) {
			unlocked = false
			reconnect()
		} else {
			showPairing('ended')
		}
	}

	$navBar.on('click', '#lock-remote', function (event) {
		event.preventDefault()
		if (socket.connected) {
			socket.emit('lock')
		} else {
			socket.disconnect()
		}
		localStorage.removeItem('mirror-device')
		showPairing()
	})

	var lastActivity = 0
	$(document).on('mousedown keydown touchstart input', function () {
		var now = Date.now()
		if (unlocked && socket.connected && now - lastActivity > 30000) {
			lastActivity = now
			socket.emit('activity')
		}
	})

	$(window).on('pageshow', function (event) {
		if (event.originalEvent.persisted) {
			window.location.reload()
		}
	})

	$(window).on('hashchange', function () {
		var pin = readPinFromAddress()
		if (pin && !(unlocked && remembered)) {
			connectWithCredential(pin, false)
		}
	})

	$('#pin-form').on('submit', function (event) {
		event.preventDefault()
		var credential = $('#pin-box').val()
		if (credential) {
			connectWithCredential(credential, $('#remember-device').is(':checked'))
		}
	})

	$('#show-qr').on('click', function () {
		var $status = $('#show-qr-status')
		$.ajax({
			url: '/show-remote-qr',
			type: 'POST',
			headers: { 'X-Smart-Mirror': '1' }
		}).done(function () {
			$status.text('Look at the mirror for the QR code and PIN.').show()
		}).fail(function (xhr) {
			$status.text(xhr.status === 429
				? 'The QR code was just requested. Look at the mirror, or try again in a few seconds.'
				: 'Could not reach the mirror. Say "Show remote link" to the mirror instead.').show()
		})
	})
	// index vars	
	var $speak = $('#speak')
	var $nospeak = $('#no-speak')
	var $commandBox = $('#command-box')
	// config vars
	var timeoutID

	/*
	
	   _____ _ _      _         _______ _                            
	  / ____| (_)    | |       / / ____| |                           
	 | |    | |_  ___| | __   / / |    | |__   __ _ _ __   __ _  ___ 
	 | |    | | |/ __| |/ /  / /| |    | '_ \ / _` | '_ \ / _` |/ _ \
	 | |____| | | (__|   <  / / | |____| | | | (_| | | | | (_| |  __/
	  \_____|_|_|\___|_|\_\/_/   \_____|_| |_|\__,_|_| |_|\__, |\___|
														   __/ |     
														  |___/      
	
	*/

	// watch out in case the libraries don't load
	if(location.href.split("/").slice(-1) =='config.html'){
		if(typeof JSONForm !== 'object'){
			$pairing.hide()
			$pageContent.show()
			$('#outMsg').html("Unable to load Required Libraries <br> Please try again in a few moments")
			showElm('#out', 1)
			return false;
		}
	}
	// index clicks
	$('#command-bttn').click(function () {
		$('#speech-error').hide()
		var x = $commandBox.val();
		$commandBox.val('')
		socket.emit('clickWakeUp')
		socket.emit('command', x)
	})

	$('#devtools').change(function () {
		socket.emit('devtools', $(this).is(":checked"))
	});

	$('#kiosk').click(function () {
		socket.emit('kiosk')
	});

	$('#reload').click(function () {
		socket.emit('reload')
	})

	$('#wakeUp').click(function () {
		socket.emit('clickWakeUp')
	})

	$('#sleep').click(function () {
		socket.emit('clickSleep')
	})

	// config clicks
	$('#outClose').click(function () {
		clearTimeout(timeoutID)
		hideElm('#out')
	});

	/*
	
	   _____            _        _     ______               _       
	  / ____|          | |      | |   |  ____|             | |      
	 | (___   ___   ___| | _____| |_  | |____   _____ _ __ | |_ ___ 
	  \___ \ / _ \ / __| |/ / _ \ __| |  __\ \ / / _ \ '_ \| __/ __|
	  ____) | (_) | (__|   <  __/ |_  | |___\ V /  __/ | | | |_\__ \
	 |_____/ \___/ \___|_|\_\___|\__| |______\_/ \___|_| |_|\__|___/
																    
																    
	
	*/

	// global socket events
	socket.on('connected', function (session, info) {
		info = info || {}
		pendingCredential = ''
		pendingRemember = false
		unlocked = true
		remembered = !!info.remembered
		lastActivity = Date.now()
		sessionStorage.setItem('mirror-session', session)
		if (info.deviceToken) {
			localStorage.setItem('mirror-device', info.deviceToken)
		} else if (!remembered) {
			localStorage.removeItem('mirror-device')
		}
		$('#pin-box').val('')
		updateLock()
		$pairing.hide()
		$pageContent.show()
		$connectionBar.removeClass('disconnected').addClass('connected')
		$connectionText.html('Connected!')
		switch (pos) {
		case "config.html":
			config_init()
			break;
		default:
			index_init()
		}
	})

	socket.on('connect_error', function (error) {
		var message = error && error.message
		if (message === 'wrong PIN') {
			showPairing(pendingCredential ? 'wrong' : '')
		} else if (message === 'too many attempts') {
			var seconds = (error.data && error.data.retryAfter) || 30
			showPairing('wrong', 'Too many attempts. Try again in ' + seconds + ' seconds.')
		} else if (message === 'sign-in failed') {
			showPairing('wrong', 'The mirror could not check your sign-in. Please try again.')
		} else if (message === 'session expired') {
			sessionLost()
		} else if (message === 'device expired') {
			localStorage.removeItem('mirror-device')
			showPairing('ended')
		}
	})

	socket.on('sessionEnded', function () {
		if (unlocked) {
			unlocked = false
			// Wait for the server to finish closing this connection before trying again.
			setTimeout(sessionLost, 0)
		}
	})

	socket.on('disconnect', function (reason) {
		if (!unlocked) {
			return
		}
		$connectionBar.removeClass('connected').addClass('disconnected')
		$connectionText.html('Disconnected :(')
		if (reason === 'io server disconnect') {
			// server forced disconnect — reconnect explicitly (v4 does not auto-retry this case)
			socket.connect()
		}
	})

	// index socket events
	socket.on('loadAnnyAng', function (data) {
		annyang.setLanguage(data)
		annyang.debug(false)
		$nospeak.addClass('hidden')
		$speak.removeClass('hidden')

		var command = {
			'*command': function (command) {
				socket.emit('clickWakeUp')
				socket.emit('command', command)
				$speak.removeClass('redMic')
			}
		}

		annyang.addCallback('error', function (error) {
			console.log(error)
			$('#speech-error').text('Unsupported on iOS/Safari');
			$('#speech-error').show()
		})

		// Add our commands to annyang
		annyang.addCommands(command)

		// Start listening. You can call this here, or attach this call to an event, button, etc.
		$('#speak').click(function () {
			$('#speech-error').hide()
			console.log('listening...')
			annyang.start({ autoRestart: false, continuous: false })
			$speak.addClass('redMic')
		})
	})
	// config socket events
	socket.on('json', function (data) {
		data.configJSON.value = $.extend({}, data.configDefault, data.config)
		console.log(data);
		data.configJSON.form.push({ "type": "submit", "title": "Submit", "order": 10000 })
		console.log(data);

		try {
			data.configJSON.onSubmitValid = function (values) {
				if (console && console.log) {
					console.log('Values extracted from submitted form', values);
					console.log(JSON.stringify(values, null, 2))

				}
				socket.emit('saveConfig', values)
				$('#outMsg').html("<p><strong>Your Configuration has submitted.</strong></p>")
				showElm('#out', 1)
			};
			data.configJSON.onSubmit = function (errors,values) {
				if (errors) {
					console.log('Validation errors 1', errors, values);
					let buildInner = ""
					errors.forEach(function (errItem) {
						let errSchemaUri = errItem.schemaUri.replace(/.+\/properties\//, "").replace("/", " >> ")
						buildInner += `<p><strong style="font-color:red">Error: ` + errItem.message +
							"</strong></br>Location: " +
							errSchemaUri +
							"</p>"
					})
					$('#outMsg').html(buildInner)
					showElm('#out', 1)
					console.log('Validation errors 2', values);
					return false;
				} 
				return true;
			};    
			data.configJSON.form.some(function (rootItm, rootIdx) {
				if (!rootItm.title) { return false }
				if (rootItm.title.toLowerCase().includes("speech")) {
					rootItm.items.some(function (formItm, formIdx) {
						if (formItm.key == 'speech.sensitivity') {
							formItm.onChange = function (evt) {
								$('#sensitivityHelper').html($(evt.target).val());
							}
							formItm.onInput = function (evt) {
								$('#sensitivityHelper').html($(evt.target).val());
							}
							data.configJSON.form[rootIdx].items[formIdx] = formItm
						}
						if (formItm.key == 'speech.audioGain') {
							formItm.onChange = function (evt) {
								$('#audioGainHelper').html($(evt.target).val());
							}
							formItm.onInput = function (evt) {
								$('#audioGainHelper').html($(evt.target).val());
							}
							data.configJSON.form[rootIdx].items[formIdx] = formItm
						}
					})
					return true
				} else {
					return false
				}
			})

			$('#result').html('<form id="result-form" class="form-vertical"></form>');
			$('#result-form').jsonForm(data.configJSON);

		}
		catch (e) {
			$('#result').html('<pre>Entered content is not yet a valid' +
				' JSON Form object.\n\nThe JSON Form library returned:\n' +
				e.stack + '</pre>');
			console.error("error stack", e.stack)
			return;
		}
	})

	socket.on("saved", function (msg) {
		if (!msg) {
			msg = "I Could not save your configuration. Don't give me that look, I'm just as sad about it as you are."
		}
		$('#outMsg').html("<p><strong>" + msg + "</strong></p>")
		showElm('#out', 1)
	})

	/*
	
	  ______                _   _                 
	 |  ____|              | | (_)                
	 | |__ _   _ _ __   ___| |_ _  ___  _ __  ___ 
	 |  __| | | | '_ \ / __| __| |/ _ \| '_ \/ __|
	 | |  | |_| | | | | (__| |_| | (_) | | | \__ \
	 |_|   \__,_|_| |_|\___|\__|_|\___/|_| |_|___/
												  
												  
	
	*/

	// global functions
	function isIosDevice() {
		var iosDeviceList = [
			"iPhone", "iPod", "iPad", "iPhone Simulator", "iPod Simulator",
			"iPad Simulator", "Pike v7.6 release 92", "Pike v7.8 release 517"
		]
		return iosDeviceList.some(function (device) {
			return device == navigator.platform
		})
	}

	function index_init() {
		if (isIosDevice()) {
			$speak.addClass('hidden')
			$nospeak.removeClass('hidden')
		}
		// v3: annyang is always defined; check SpeechRecognition support instead
		if (annyang && annyang.isSpeechRecognitionSupported()) {
			socket.emit('getAnnyAng')
		}
	}

	function accessPanel() {
		var $panel = $('#remote-access')
		if ($panel.length) {
			return $panel
		}
		$panel = $('<div class="panel panel-default" id="remote-access">' +
			'<div class="panel-heading"><a href="#" id="remote-access-toggle" class="remote-access-toggle">Remote access</a> ' +
			'<span id="remote-access-summary" class="text-muted"></span></div>' +
			'<div class="panel-body" id="remote-access-body" style="display:none">' +
			'<h4>Password</h4>' +
			'<p class="text-muted">Use this password to sign in from anywhere on your network. The PIN on the mirror still works too.</p>' +
			'<form id="password-form" class="password-form">' +
			'<input type="text" name="username" value="smart-mirror" autocomplete="username" style="display:none" aria-hidden="true" tabindex="-1">' +
			'<div class="form-group" id="current-password-group"><label for="current-password">Current password</label>' +
			'<input type="password" id="current-password" class="form-control" autocomplete="current-password"></div>' +
			'<div class="form-group"><label for="new-password">New password</label>' +
			'<input type="password" id="new-password" class="form-control" autocomplete="new-password" minlength="8" maxlength="256" required></div>' +
			'<div class="form-group"><label for="confirm-password">Repeat new password</label>' +
			'<input type="password" id="confirm-password" class="form-control" autocomplete="new-password" minlength="8" maxlength="256" required></div>' +
			'<p class="text-muted" id="password-warning">Changing the password signs out your other devices.</p>' +
			'<button type="submit" class="btn btn-primary" id="save-password">Save password</button>' +
			'</form>' +
			'<p id="access-message" class="alert" style="display:none"></p>' +
			'<h4>Remembered devices</h4>' +
			'<p class="text-muted">These devices stay signed in for 30 days. Remove one to sign it out.</p>' +
			'<ul class="list-group" id="device-list"></ul>' +
			'<button type="button" class="btn btn-default" id="remember-this-device">Remember this device for 30 days</button>' +
			'</div></div>')
		$pageContent.prepend($panel)
		return $panel
	}

	function accessMessage(text, ok) {
		$('#access-message').removeClass('alert-success alert-danger').addClass(ok ? 'alert-success' : 'alert-danger').text(text).show()
	}

	function renderAccess(info) {
		if (!unlocked || !info) {
			return
		}
		accessPanel()
		$('#remote-access-summary').text(info.hasPassword ? 'Password set' : 'No password set yet')
		$('#current-password-group, #password-warning').toggle(info.hasPassword)
		$('#current-password').prop('required', info.hasPassword)
		$('#save-password').text(info.hasPassword ? 'Change password' : 'Set password')
		$('#remember-this-device').toggle(!info.currentDevice)
		remembered = !!info.currentDevice
		updateLock()
		var $list = $('#device-list').empty()
		if (!info.devices.length) {
			$list.append($('<li class="list-group-item text-muted">').text('No remembered devices.'))
		}
		info.devices.forEach(function (device) {
			var current = device.id === info.currentDevice
			var $item = $('<li class="list-group-item clearfix">')
			$('<button type="button" class="btn btn-danger btn-sm pull-right remove-device">').text('Remove').attr('data-id', device.id).appendTo($item)
			$('<strong>').text(device.name + (current ? ' (this device)' : '')).appendTo($item)
			$('<div class="text-muted">').text('Last used ' + new Date(device.lastUsed).toLocaleString() + '. Expires ' + new Date(device.expires).toLocaleDateString() + '.').appendTo($item)
			$list.append($item)
		})
	}

	function loadAccess() {
		socket.emit('getAccess', renderAccess)
	}

	socket.on('accessChanged', function () {
		if (unlocked && pos === 'config.html') {
			loadAccess()
		}
	})

	$pageContent.on('click', '#remote-access-toggle', function (event) {
		event.preventDefault()
		$('#remote-access-body').toggle()
	})

	$pageContent.on('submit', '#password-form', function (event) {
		event.preventDefault()
		var password = $('#new-password').val()
		if (password !== $('#confirm-password').val()) {
			accessMessage('The new passwords do not match.', false)
			return
		}
		var $button = $('#save-password').prop('disabled', true)
		socket.emit('setPassword', { current: $('#current-password').val(), password: password }, function (result) {
			$button.prop('disabled', false)
			if (result && result.ok) {
				if (result.deviceToken) {
					localStorage.setItem('mirror-device', result.deviceToken)
				}
				$('#password-form')[0].reset()
				accessMessage('Password saved.', true)
			} else {
				accessMessage((result && result.error) || 'Could not save the password.', false)
			}
		})
	})

	$pageContent.on('click', '#remember-this-device', function () {
		var $button = $(this).prop('disabled', true)
		socket.emit('rememberDevice', function (result) {
			$button.prop('disabled', false)
			if (result && result.ok) {
				localStorage.setItem('mirror-device', result.deviceToken)
				accessMessage('This device will stay signed in for 30 days.', true)
			} else {
				accessMessage((result && result.error) || 'Could not remember this device.', false)
			}
		})
	})

	$pageContent.on('click', '.remove-device', function () {
		socket.emit('removeDevice', $(this).attr('data-id'), function () {
			accessMessage('Device removed.', true)
		})
	})

	function config_init() {
		socket.emit('getForm', true)
		loadAccess()
	}

	// config functions
	function hideElm(element) {
		$(element).fadeOut("fast")
	}
	function showElm(element, timeOutMins = 1) {
		var timeOutMillis = timeOutMins * 60000
		$(element).fadeIn()
		timeoutID = setTimeout(function () {
			hideElm(element);
		}, timeOutMillis)
	}




})
