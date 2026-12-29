/**
 * Password and remembered devices for the smart-mirror remote.
 * Only hashes are written to disk.
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const DEVICE_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000
const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 256
const MAX_DEVICES = 50
const SCRYPT = { N: 16384, r: 8, p: 1 }

function scrypt(password, salt, params) {
	return new Promise(function (resolve, reject) {
		crypto.scrypt(password, salt, 64, params, function (err, key) {
			if (err) {
				reject(err)
			} else {
				resolve(key)
			}
		})
	})
}

function hashToken(token) {
	return crypto.createHash('sha256').update(String(token)).digest('hex')
}

function sameString(a, b) {
	const left = Buffer.from(String(a))
	const right = Buffer.from(String(b))
	return left.length === right.length && crypto.timingSafeEqual(left, right)
}

function passwordProblem(password) {
	if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
		return 'Use at least ' + MIN_PASSWORD_LENGTH + ' characters.'
	}
	if (password.length > MAX_PASSWORD_LENGTH) {
		return 'Use at most ' + MAX_PASSWORD_LENGTH + ' characters.'
	}
	return ''
}

function describeDevice(userAgent) {
	const ua = String(userAgent || '')
	let browser = 'Browser'
	if (/Edg\//.test(ua)) browser = 'Edge'
	else if (/OPR\//.test(ua)) browser = 'Opera'
	else if (/Firefox\/|FxiOS\//.test(ua)) browser = 'Firefox'
	else if (/Chrome\/|CriOS\//.test(ua)) browser = 'Chrome'
	else if (/Safari\//.test(ua)) browser = 'Safari'
	let system = ''
	if (/iPhone/.test(ua)) system = 'iPhone'
	else if (/iPad/.test(ua)) system = 'iPad'
	else if (/Android/.test(ua)) system = 'Android'
	else if (/Windows/.test(ua)) system = 'Windows'
	else if (/Mac OS X|Macintosh/.test(ua)) system = 'Mac'
	else if (/Linux/.test(ua)) system = 'Linux'
	return system ? browser + ' on ' + system : browser
}

function createAuthStore(dir) {
	const file = path.join(dir, 'remote-auth.json')
	let state = { password: null, devices: [] }
	let stamp = null

	function fileStamp() {
		try {
			const stat = fs.statSync(file)
			return stat.ino + ':' + stat.mtimeMs + ':' + stat.size
		} catch (e) {
			return 'missing'
		}
	}

	// The command line tool can change this file while the mirror is running.
	function load() {
		const current = fileStamp()
		if (current === stamp) {
			return state
		}
		stamp = current
		state = { password: null, devices: [] }
		if (current !== 'missing') {
			try {
				const data = JSON.parse(fs.readFileSync(file, 'utf8'))
				state.password = data.password && data.password.salt && data.password.hash ? data.password : null
				state.devices = Array.isArray(data.devices) ? data.devices : []
			} catch (e) {
				console.error('Could not read remote-auth.json: ' + e.message)
			}
		}
		return state
	}

	function save() {
		const now = Date.now()
		state.devices = state.devices.filter(function (d) { return d.expires > now })
		const temp = file + '.' + process.pid + '.tmp'
		fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 })
		fs.renameSync(temp, file)
		stamp = fileStamp()
	}

	function liveDevices() {
		const now = Date.now()
		return load().devices.filter(function (d) { return d.expires > now })
	}

	return {
		hasPassword: function () {
			return !!load().password
		},

		// Changes whenever the password changes, so older sessions can be ended.
		passwordVersion: function () {
			const password = load().password
			return password ? password.salt : ''
		},

		checkPassword: async function (given) {
			const stored = load().password
			if (!stored || typeof given !== 'string' || !given || given.length > MAX_PASSWORD_LENGTH) {
				return false
			}
			const key = await scrypt(given, Buffer.from(stored.salt, 'hex'), { N: stored.N, r: stored.r, p: stored.p })
			const expected = Buffer.from(stored.hash, 'hex')
			return key.length === expected.length && crypto.timingSafeEqual(key, expected)
		},

		// Setting a password signs out every remembered device.
		setPassword: async function (password) {
			const problem = passwordProblem(password)
			if (problem) {
				throw new Error(problem)
			}
			const salt = crypto.randomBytes(16)
			const key = await scrypt(password, salt, SCRYPT)
			load()
			state.password = { salt: salt.toString('hex'), hash: key.toString('hex'), N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }
			state.devices = []
			save()
		},

		addDevice: function (userAgent) {
			load()
			const token = crypto.randomBytes(32).toString('hex')
			const now = Date.now()
			const device = {
				id: crypto.randomBytes(8).toString('hex'),
				tokenHash: hashToken(token),
				name: describeDevice(userAgent),
				created: now,
				lastUsed: now,
				expires: now + DEVICE_LIFETIME_MS
			}
			state.devices = liveDevices().concat(device).slice(-MAX_DEVICES)
			save()
			return { id: device.id, token: token }
		},

		findDevice: function (token) {
			if (typeof token !== 'string' || !token) {
				return null
			}
			const wanted = hashToken(token)
			const device = liveDevices().find(function (d) { return sameString(d.tokenHash, wanted) })
			if (!device) {
				return null
			}
			device.lastUsed = Date.now()
			save()
			return device.id
		},

		hasDevice: function (id) {
			return liveDevices().some(function (d) { return d.id === id })
		},

		removeDevice: function (id) {
			load()
			const before = state.devices.length
			state.devices = state.devices.filter(function (d) { return d.id !== id })
			if (state.devices.length !== before) {
				save()
				return true
			}
			return false
		},

		listDevices: function () {
			return liveDevices().map(function (d) {
				return { id: d.id, name: d.name, created: d.created, lastUsed: d.lastUsed, expires: d.expires }
			})
		}
	}
}

// Slows down guessing. Each address gets a few free tries, then waits longer each time.
function createLimiter() {
	const FREE_TRIES = 5
	const BASE_WAIT_MS = 30 * 1000
	const MAX_WAIT_MS = 15 * 60 * 1000
	const GLOBAL_LIMIT = 30
	const GLOBAL_WINDOW_MS = 15 * 60 * 1000
	const byAddress = new Map()
	let globalFailures = []

	function entry(address) {
		let item = byAddress.get(address)
		if (!item) {
			item = { failures: 0, until: 0, last: 0, busy: false }
			byAddress.set(address, item)
		}
		return item
	}

	return {
		// Returns how long to wait in ms, or 0 when a try may start.
		begin: function (address) {
			const now = Date.now()
			byAddress.forEach(function (item, key) {
				if (!item.busy && now - item.last > 2 * MAX_WAIT_MS && now >= item.until) {
					byAddress.delete(key)
				}
			})
			globalFailures = globalFailures.filter(function (t) { return now - t < GLOBAL_WINDOW_MS })
			if (globalFailures.length >= GLOBAL_LIMIT) {
				return Math.max(1, globalFailures[0] + GLOBAL_WINDOW_MS - now)
			}
			const item = entry(address)
			if (now < item.until) {
				return item.until - now
			}
			if (item.busy) {
				return 1000
			}
			item.busy = true
			item.last = now
			return 0
		},
		fail: function (address) {
			const now = Date.now()
			const item = entry(address)
			item.busy = false
			item.failures++
			item.last = now
			globalFailures.push(now)
			if (item.failures >= FREE_TRIES) {
				item.until = now + Math.min(MAX_WAIT_MS, BASE_WAIT_MS * Math.pow(2, item.failures - FREE_TRIES))
			}
		},
		succeed: function (address) {
			byAddress.delete(address)
		},
		release: function (address) {
			entry(address).busy = false
		}
	}
}

module.exports = {
	createAuthStore: createAuthStore,
	createLimiter: createLimiter,
	passwordProblem: passwordProblem,
	sameString: sameString
}
