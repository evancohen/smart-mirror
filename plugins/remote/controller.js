function Remote($scope, $timeout, SpeechService, Focus) {
	var hideTimer = null;

	function showRemote() {
		const interfaces = require('os').networkInterfaces()
		let addresses = []
		for (let k in interfaces) {
			for (let k2 in interfaces[k]) {
				let address = interfaces[k][k2]
				if (address.family === 'IPv4' && !address.internal) {
					addresses.push(address.address)
				}
			}
		}
		const pinPath = require('path').join(require('url').fileURLToPath(new URL('.', window.location.href)), 'remote-pin.txt')
		const pin = require('fs').readFileSync(pinPath, 'utf8').trim()
		$scope.remoteText = addresses[0] + ":" + config.remote.port;
		$scope.remotePin = pin;
		// draw the QR code here; Google's chart API now returns 404 for it
		const { toSVGString } = require('qrdx/core')
		const svg = toSVGString({
			value: "http://" + $scope.remoteText + "/#pin=" + pin,
			size: 400,
			margin: 4,
			bodyPattern: "square",
			cornerEyePattern: "square",
			cornerEyeDotPattern: "square",
			shapeRendering: "crispEdges"
		})
		$scope.remoteImage = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
		Focus.change("remote");
	}

	if (config.remote && config.remote.enabled) {
		SpeechService.addCommand('show_remoteQR', function () {
			showRemote()
		});

		// Requested from the remote web page before it has the PIN.
		const ipc = require('electron').ipcRenderer
		const onShowRemoteQR = function () {
			$scope.$applyAsync(function () {
				showRemote()
				$timeout.cancel(hideTimer)
				hideTimer = $timeout(function () {
					if (Focus.get() === 'remote' && !$scope.firstRun) {
						Focus.change('default')
					}
				}, 120000)
			})
		}
		// A remote connected with the right PIN, so the QR code can go away.
		const onRemoteConnected = function () {
			$scope.$applyAsync(function () {
				if (Focus.get() === 'remote' && !$scope.firstRun) {
					$timeout.cancel(hideTimer)
					Focus.change('default')
				}
			})
		}
		ipc.on('showRemoteQR', onShowRemoteQR)
		ipc.on('connected', onRemoteConnected)
		$scope.$on('$destroy', function () {
			ipc.removeListener('showRemoteQR', onShowRemoteQR)
			ipc.removeListener('connected', onRemoteConnected)
			$timeout.cancel(hideTimer)
		})
	} 
    
	// First Run
	if (config.remote.firstRun) {
		$scope.firstRun = true;
		showRemote()
	}
}

angular.module('SmartMirror')
	.controller('Remote', Remote);
