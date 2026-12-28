"use strict";

const http = require("node:http");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { io } = require("socket.io-client");

function waitFor(socket, event, predicate = () => true) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			socket.off(event, listener);
			reject(new Error(`Timed out waiting for ${event}`));
		}, 5000);
		const listener = value => {
			if (!predicate(value)) return;
			clearTimeout(timer);
			socket.off(event, listener);
			resolve(value);
		};
		socket.on(event, listener);
	});
}

async function reservePort() {
	const server = http.createServer();
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Could not reserve a port");
	await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
	return address.port;
}

async function startIntegrationServer() {
	const envKeys = [
		"PORT",
		"DATABASE_URL",
		"DATABASE_NAME",
		"PRODUCTION0",
		"IP_CONNECTION_RATE_LIMIT",
		"IP_CONNECTION_LIMIT",
		"CLIENT_MESSAGE_RATE_LIMIT",
		"MAX_IP_ACCOUNT_PER_DAY",
		"MAX_IP_ACCOUNT_PER_HOUR",
		"NODE_ENV"
	];
	const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
	const memoryServer = await MongoMemoryServer.create();
	const processListeners = {
		uncaughtException: process.listeners("uncaughtException"),
		SIGTERM: process.listeners("SIGTERM")
	};
	const port = await reservePort();
	const origin = "http://integration.test";
	Object.assign(process.env, {
		PORT: String(port),
		DATABASE_URL: memoryServer.getUri("integration"),
		DATABASE_NAME: "integration",
		PRODUCTION0: origin,
		IP_CONNECTION_RATE_LIMIT: "20",
		IP_CONNECTION_LIMIT: "20",
		CLIENT_MESSAGE_RATE_LIMIT: "100",
		MAX_IP_ACCOUNT_PER_DAY: "1000",
		MAX_IP_ACCOUNT_PER_HOUR: "1000",
		NODE_ENV: "test"
	});

	const nodemailer = require("nodemailer");
	const mongodb = require("mongodb");
	const originalCreateTransport = nodemailer.createTransport;
	const sentEmails = [];
	nodemailer.createTransport = () => ({
		sendMail(options, callback) {
			sentEmails.push(options);
			callback(null, { accepted: [options.to] });
		}
	});

	let server;
	try {
		const appPath = require.resolve("../../app");
		delete require.cache[appPath];
		server = require("../../app");
	} finally {
		nodemailer.createTransport = originalCreateTransport;
	}

	await new Promise((resolve, reject) => {
		if (server.App.listening) return resolve();
		const timeout = setTimeout(() => reject(new Error("Timed out waiting for the server to listen")), 5000);
		server.App.once("listening", () => {
			clearTimeout(timeout);
			resolve();
		});
		server.App.once("error", error => {
			clearTimeout(timeout);
			reject(error);
		});
	});

	const clients = [];
	return {
		sentEmails,
		async connectClient() {
			const client = io(`http://127.0.0.1:${port}`, {
				transports: ["websocket"],
				extraHeaders: { origin },
				reconnection: false
			});
			clients.push(client);
			const connected = waitFor(client, "connect");
			const info = waitFor(client, "ServerInfo");
			await connected;
			const serverInfo = await info;
			if (typeof serverInfo.Time !== "number" || typeof serverInfo.OnlinePlayers !== "number") {
				throw new Error("Invalid server info response");
			}
			return client;
		},
		async createAccount(client, accountName, name, email) {
			const response = waitFor(client, "CreationResponse");
			client.emit("AccountCreate", { Name: name, AccountName: accountName, Password: "PASS123", Email: email });
			const result = await response;
			if (result.ServerAnswer !== "AccountCreated") throw new Error(`Account creation failed: ${result}`);
			return result;
		},
		async getAccount(accountName) {
			const mongoClient = await mongodb.MongoClient.connect(memoryServer.getUri("integration"), {
				useUnifiedTopology: true,
				useNewUrlParser: true
			});
			try {
				return await mongoClient.db("integration").collection("Accounts").findOne({ AccountName: accountName });
			} finally {
				await new Promise((resolve, reject) => {
					mongoClient.close(false, error => error ? reject(error) : resolve());
				});
			}
		},
		async setAccountDifficultyLastChange(accountName, timestamp) {
			const mongoClient = await mongodb.MongoClient.connect(memoryServer.getUri("integration"), {
				useUnifiedTopology: true,
				useNewUrlParser: true
			});
			try {
				await mongoClient.db("integration").collection("Accounts").updateOne(
					{ AccountName: accountName },
					{ $set: { "Difficulty.LastChange": timestamp } }
				);
			} finally {
				await new Promise((resolve, reject) => {
					mongoClient.close(false, error => error ? reject(error) : resolve());
				});
			}
		},
		async setAccountOwnership(accountName, ownership, owner) {
			const mongoClient = await mongodb.MongoClient.connect(memoryServer.getUri("integration"), {
				useUnifiedTopology: true,
				useNewUrlParser: true
			});
			try {
				await mongoClient.db("integration").collection("Accounts").updateOne(
					{ AccountName: accountName },
					{ $set: { Ownership: ownership, Owner: owner } }
				);
			} finally {
				await new Promise((resolve, reject) => {
					mongoClient.close(false, error => error ? reject(error) : resolve());
				});
			}
		},
		emitAndWait(client, outgoing, incoming, data) {
			const response = waitFor(client, incoming);
			client.emit(outgoing, data);
			return response;
		},
		async close() {
			for (const client of clients) client.disconnect();
			await server.close();
			await memoryServer.stop();
			for (const event of ["uncaughtException", "SIGTERM"]) {
				for (const listener of process.listeners(event)) {
					if (!processListeners[event].includes(listener)) process.off(event, listener);
				}
			}
			for (const key of envKeys) {
				if (previousEnv[key] === undefined) delete process.env[key];
				else process.env[key] = previousEnv[key];
			}
		}
	};
}

module.exports = { startIntegrationServer, waitFor };
