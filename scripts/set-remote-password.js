/**
 * Set or reset the password for the smart-mirror remote page.
 * Usage: npm run set-remote-password
 */
const path = require('path')
const readline = require('readline')
const remoteAuth = require('../remote-auth')

function askHidden(rl, question) {
	return new Promise(function (resolve) {
		rl.muted = false
		rl.question(question, function (answer) {
			rl.muted = false
			process.stdout.write('\n')
			resolve(answer)
		})
		rl.muted = true
	})
}

async function main() {
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY })
	const write = rl._writeToOutput
	rl._writeToOutput = function (text) {
		if (!rl.muted) {
			write.call(rl, text)
		}
	}
	rl.on('SIGINT', function () {
		process.stdout.write('\n')
		process.exit(1)
	})

	let password
	if (process.stdin.isTTY) {
		password = await askHidden(rl, 'New remote password: ')
		const again = await askHidden(rl, 'Repeat password: ')
		if (password !== again) {
			throw new Error('The passwords do not match.')
		}
	} else {
		password = await new Promise(function (resolve) {
			rl.once('line', resolve)
			rl.once('close', function () { resolve('') })
		})
	}
	rl.close()

	const store = remoteAuth.createAuthStore(path.join(__dirname, '..'))
	await store.setPassword(password)
	console.log('Remote password saved. Remembered devices will need to sign in again.')
}

main().then(function () {
	process.exit(0)
}, function (e) {
	console.error(e.message)
	process.exit(1)
})
