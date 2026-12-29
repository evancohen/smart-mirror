/**
 * smart-mirror remote by Evan Cohen
 */
const stream = require('stream')
const _ = require('lodash')
const crypto = require('crypto')
const remoteAuth = require('./remote-auth')
let remote = new stream.Writable()

remote.start = function () {
	const express = require('express')
	const app = express()
	const fs = require('fs')
	const getConfigSchema = require('./remote/config.schema.js')

	let config = ""
	let configDefault = ""
	let configJSON = ""
	let configPath = __dirname + "/config.json"
	let configDefaultPath = __dirname + "/remote/.config.default.json"

	function getFiles() {
		configDefault = JSON.parse(fs.readFileSync(configDefaultPath, "utf8"))

		if (fs.existsSync(configPath)) {
			try {
				config = JSON.parse(fs.readFileSync(configPath, "utf8")) //json'd config file     
			} catch (e) {
				config = configDefault
			}
		} else {
			config = configDefault
		}
		configDefault = JSON.parse(fs.readFileSync(configDefaultPath, "utf8"))
		//TODO this is async, all of the remote should be async too

	}
	getFiles()

	const path = require('path')

	// PIN for the remote. The mirror shows it on its own screen (see plugins/remote/controller.js)
	const pinPath = path.join(__dirname, 'remote-pin.txt')
	if (!fs.existsSync(pinPath)) {
		fs.writeFileSync(pinPath, crypto.randomBytes(6).toString('hex'), { mode: 0o600 })
	}
	const pin = fs.readFileSync(pinPath, 'utf8').trim()
	const authStore = remoteAuth.createAuthStore(__dirname)
	const limiter = remoteAuth.createLimiter()

	const server = require('http').createServer(app)

	// Start the server
	server.listen(config.remote.port)
	// Serve jsonform / annyang / fontawesome straight from node_modules — no postinstall copy into remote/.
	app.use('/jsonform', express.static(path.join(__dirname, 'node_modules', 'jsonform')))
	app.use('/annyang', express.static(path.join(__dirname, 'node_modules', 'annyang', 'dist')))
	app.use('/fontawesome', express.static(path.join(__dirname, 'node_modules', '@fortawesome', 'fontawesome-free')))
	// Anyone on the network may ask the mirror to show its QR code.
	// The PIN is only drawn on the mirror screen and is never returned here.
	let lastQrRequest = 0
	app.post('/show-remote-qr', function (req, res) {
		// A custom header keeps other websites from triggering this with a plain form post.
		if (req.get('X-Smart-Mirror') !== '1') {
			return res.sendStatus(403)
		}
		const now = Date.now()
		if (now - lastQrRequest < 5000) {
			return res.sendStatus(429)
		}
		lastQrRequest = now
		remote.emit('showRemoteQR')
		res.sendStatus(204)
	})
	// Use the remote directory and initilize socket connection
	app.use(express.static(__dirname + '/remote'))
	// The remote page comes from this same server, so no other website needs access.
	const { Server } = require('socket.io')
	remote.io = new Server(server, {
		maxHttpBufferSize: 1e7
	})
	// A correct password or PIN starts a session. Sessions live only in memory,
	// so restarting the mirror ends all of them. Remembered devices can start a new one.
	const SESSION_IDLE_MS = 15 * 60 * 1000
	const sessions = new Map()

	function endSession(token) {
		const session = sessions.get(token)
		if (!session) {
			return
		}
		clearTimeout(session.timer)
		sessions.delete(token)
		session.sockets.forEach(function (socket) {
			socket.emit('sessionEnded')
			socket.disconnect(true)
		})
	}

	function sessionValid(session) {
		if (session.passwordVersion !== authStore.passwordVersion()) {
			return false
		}
		if (session.deviceId) {
			return authStore.hasDevice(session.deviceId)
		}
		return Date.now() - session.lastActive < SESSION_IDLE_MS
	}

	function touchSession(token) {
		const session = sessions.get(token)
		if (!session) {
			return false
		}
		if (!sessionValid(session)) {
			endSession(token)
			return false
		}
		session.lastActive = Date.now()
		clearTimeout(session.timer)
		session.timer = null
		if (!session.deviceId) {
			session.timer = setTimeout(function () { endSession(token) }, SESSION_IDLE_MS)
			session.timer.unref()
		}
		return true
	}

	function endInvalidSessions() {
		Array.from(sessions.keys()).forEach(function (token) {
			if (!sessionValid(sessions.get(token))) {
				endSession(token)
			}
		})
	}
	setInterval(endInvalidSessions, 30 * 1000).unref()

	function startSession(deviceId) {
		const token = crypto.randomBytes(32).toString('hex')
		sessions.set(token, {
			lastActive: Date.now(),
			timer: null,
			sockets: new Set(),
			deviceId: deviceId || null,
			passwordVersion: authStore.passwordVersion()
		})
		touchSession(token)
		return token
	}

	let changingPassword = false

	function authError(message, data) {
		const error = new Error(message)
		if (data) {
			error.data = data
		}
		return error
	}

	// Returns 'ok', 'wrong' or the number of ms to wait.
	async function checkCredential(address, given, allowPin) {
		const wait = limiter.begin(address)
		if (wait) {
			return wait
		}
		try {
			let ok = allowPin && typeof given === 'string' && !!pin && remoteAuth.sameString(given.trim().toLowerCase(), pin.toLowerCase())
			if (!ok) {
				ok = await authStore.checkPassword(given)
			}
			if (ok) {
				limiter.succeed(address)
				return 'ok'
			}
			limiter.fail(address)
			return 'wrong'
		} catch (e) {
			limiter.release(address)
			throw e
		}
	}

	remote.io.use(async function (socket, next) {
		const auth = socket.handshake.auth || {}
		try {
			if (auth.session) {
				const token = String(auth.session)
				if (touchSession(token)) {
					socket.data.session = token
					return next()
				}
				return next(authError('session expired'))
			}
			if (auth.device) {
				const deviceId = authStore.findDevice(auth.device)
				if (deviceId) {
					socket.data.session = startSession(deviceId)
					return next()
				}
				return next(authError('device expired'))
			}
			const given = typeof auth.credential === 'string' ? auth.credential : auth.pin
			if (typeof given !== 'string' || !given) {
				return next(authError('wrong PIN'))
			}
			const result = await checkCredential(socket.handshake.address, given, true)
			if (typeof result === 'number') {
				return next(authError('too many attempts', { retryAfter: Math.ceil(result / 1000) }))
			}
			if (result !== 'ok') {
				return next(authError('wrong PIN'))
			}
			let deviceId = null
			if (auth.remember === true) {
				const device = authStore.addDevice(socket.handshake.headers['user-agent'])
				deviceId = device.id
				socket.data.deviceToken = device.token
			}
			socket.data.session = startSession(deviceId)
			socket.data.newSession = true
			next()
		} catch (e) {
			console.error('Remote sign-in failed: ' + e.message)
			next(authError('sign-in failed'))
		}
	})

	/**
   * When the connection begins
   */
	remote.io.on('connection', function (socket) {
		const token = socket.data.session
		const session = sessions.get(token)
		if (!session) {
			socket.emit('sessionEnded')
			socket.disconnect(true)
			return
		}
		session.sockets.add(socket)
		socket.use(function (packet, next) {
			if (touchSession(token)) {
				next()
			}
		})
		socket.on('lock', function () {
			// Locking a remembered device forgets it, or the next visit would sign straight back in.
			if (session.deviceId) {
				authStore.removeDevice(session.deviceId)
				endInvalidSessions()
				remote.io.emit('accessChanged')
			}
			endSession(token)
		})

		socket.emit('connected', token, { deviceToken: socket.data.deviceToken || '', remembered: !!session.deviceId })
		if (socket.data.newSession) {
			remote.emit('connected')
		}
		if (socket.data.deviceToken) {
			socket.broadcast.emit('accessChanged')
		}

		function accessInfo() {
			return {
				hasPassword: authStore.hasPassword(),
				currentDevice: session.deviceId,
				devices: authStore.listDevices()
			}
		}

		function reply(ack, value) {
			if (typeof ack === 'function') {
				ack(value)
			}
		}

		socket.on('getAccess', function (ack) {
			reply(ack, accessInfo())
		})

		socket.on('setPassword', async function (data, ack) {
			data = data || {}
			const problem = remoteAuth.passwordProblem(data.password)
			if (problem) {
				return reply(ack, { error: problem })
			}
			if (changingPassword) {
				return reply(ack, { error: 'The password is already being changed.' })
			}
			changingPassword = true
			await changePassword(data, ack)
			changingPassword = false
		})

		async function changePassword(data, ack) {
			try {
				if (authStore.hasPassword()) {
					const result = await checkCredential(socket.handshake.address, String(data.current || ''), false)
					if (typeof result === 'number') {
						return reply(ack, { error: 'Too many attempts. Try again in ' + Math.ceil(result / 1000) + ' seconds.' })
					}
					if (result !== 'ok') {
						return reply(ack, { error: 'The current password is not correct.' })
					}
				}
				if (!touchSession(token)) {
					return
				}
				const wasRemembered = !!session.deviceId
				await authStore.setPassword(data.password)
				let deviceToken = ''
				if (sessions.get(token) === session) {
					session.passwordVersion = authStore.passwordVersion()
					if (wasRemembered) {
						const device = authStore.addDevice(socket.handshake.headers['user-agent'])
						session.deviceId = device.id
						deviceToken = device.token
					}
				}
				endInvalidSessions()
				remote.io.emit('accessChanged')
				reply(ack, { ok: true, deviceToken: deviceToken })
			} catch (e) {
				console.error('Could not save the remote password: ' + e.message)
				reply(ack, { error: 'Could not save the password.' })
			}
		}

		socket.on('rememberDevice', function (ack) {
			if (session.deviceId) {
				return reply(ack, { error: 'This device is already remembered.' })
			}
			const device = authStore.addDevice(socket.handshake.headers['user-agent'])
			session.deviceId = device.id
			touchSession(token)
			remote.io.emit('accessChanged')
			reply(ack, { ok: true, deviceToken: device.token })
		})

		socket.on('removeDevice', function (id, ack) {
			authStore.removeDevice(String(id || ''))
			reply(ack, { ok: true })
			endInvalidSessions()
			remote.io.emit('accessChanged')
		})

		// When the mirror recieves a remote command
		socket.on('command', function (command) {
			remote.emit('command', command)
		})

		socket.on('devtools', function (open) {
			remote.emit('devtools', open)
		})

		socket.on('kiosk', function () {
			remote.emit('kiosk')
		})

		socket.on('reload', function () {
			remote.emit('reload')
		})

		socket.on('clickWakeUp', function () {
			remote.emit('wakeUp')
		})
		socket.on('clickSleep', function () {
			remote.emit('sleep')
		})

		socket.on('getAnnyAng', function () {
			socket.emit('loadAnnyAng', (typeof config.general.language != 'undefined') ? config.general.language : 'en-US')
		})

		socket.on('saveConfig', function (data) { // used to save the form JSON
			// ALSA runs a command for device names like "file:'|command'", so accept only plain device names
			const device = data && data.speech && data.speech.device
			if (device && !/^(default|(plug)?hw:[\w=]+(,[\w=]+)*)$/.test(device)) {
				console.error('Settings not saved: unknown sound device name')
				return
			}
			fs.writeFile(configPath, JSON.stringify(data, null, 2), "utf8", function (err) {
				if (err) {
					console.error(err)
				} else {
					checkForActiveChanged(config,data)
					remote.emit('relaunch', data)
				}
			})
		})

		socket.on('getForm', function () {
			getConfigSchema(config, function (configSchema) {
				configSchema.form.sort(function (a, b) { return a.order - b.order })
				configJSON = configSchema
				socket.emit("json", { "configJSON": configJSON, "configDefault": configDefault, "config": config })
			})
		})

		socket.on('disconnect', function () {
			session.sockets.delete(socket)
			remote.emit('disconnected')
		})

	}) // end - connection

	function checkForActiveChanged(oldConfig,newConfig){
		// if the new plugin config, doesn't match the old
		let cleanup=false
		let ok = oldConfig.plugins
		let nk = newConfig.plugins			
		// if the old and new language settings are the same , check the plugin settings
		if(newConfig.general.language.trim().toLowerCase()==oldConfig.general.language.trim().toLowerCase()){
			// if not the same content, something changed		
			if(!_.isEqual(ok, nk)){
				// if same length
				if(ok.length===nk.length){
					// make hashs
					let okh = {}
					for (let e of ok){
						okh[e.name]=e
					}
					// of both arrays
					let nkh = {}
					for(let f of nk){
						nkh[f.name]=f
					}  
					// compare all the items for active the same
					for(let k of Object.keys(nkh)){
						if(okh[k].active !== nkh[k].active){
							// if one is different, done
							cleanup=true;
							break;
						}
					}
					// still nothing changed
					// some key name changed, don't really care about name
					// check active for all those keys
					if(cleanup == false){
						for(let l of Object.keys(okh)){
							if(okh[l].active !== nkh[l].active){							
								// if one is different, done
								cleanup=true;
								break;
							}
						}				
					}
				}
				else {
					cleanup=true
				}
			}
		}	
		else {
			// languages different
			cleanup=true;
		}
		if(cleanup){
			let langfile=__dirname+"/app/locales/"+newConfig.general.language.trim().substring(0,2)+'c.json'
			fs.unlinkSync(langfile)		
		}
	}
} // end - start

module.exports = remote
