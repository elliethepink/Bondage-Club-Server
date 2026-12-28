import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("character map positions", () => {
	let context;
	let alice;
	let bob;
	let userCount = 0;

	// Connects a new account and cleans it up when the current test finishes.
	async function createUser(name) {
		userCount++;
		const client = await context.connectClient();
		const { MemberNumber } = await context.createAccount(
			client,
			`${name.toUpperCase()}${userCount}`,
			name,
			`${name.toLowerCase()}${userCount}@example.com`
		);
		// Leaving destroys the room; the query confirms the server has done so before the next test.
		onTestFinished(async () => {
			client.emit("ChatRoomLeave", "");
			await roundTrip(client);
			client.disconnect();
		});
		return { client, MemberNumber };
	}

	// The server handles each client's messages in order, so a reply to this query means
	// anything sent to this client before it has already arrived.
	function roundTrip(client) {
		return context.emitAndWait(client, "AccountQuery", "AccountQueryResult", { Query: "EmailStatus" });
	}

	function joinRoom(user) {
		return context.emitAndWait(user.client, "ChatRoomJoin", "ChatRoomSearchResponse", { Name: "Map Room" });
	}

	// Sends a new position and returns what the observer receives about it.
	function move(user, position, observer) {
		const sync = waitFor(observer.client, "ChatRoomSyncMapData");
		user.client.emit("ChatRoomCharacterMapDataUpdate", position);
		return sync;
	}

	beforeAll(async () => {
		context = await startIntegrationServer();
	});

	// Every test starts with Alice and Bob together in a new room.
	beforeEach(async () => {
		alice = await createUser("Alice");
		bob = await createUser("Bob");
		expect(await context.emitAndWait(alice.client, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Map Room",
			Description: "Room for map position tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Admin: [alice.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");
		expect(await joinRoom(bob)).toBe("JoinedRoom");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("broadcasts a position update to other room members", async () => {
		// Alice moves, and Bob is told who moved and where to.
		const position = { Pos: { X: 4, Y: 2 }, PrivateState: {} };
		expect(await move(alice, position, bob)).toEqual({ MemberNumber: alice.MemberNumber, MapData: position });
	});

	it("does not send a position update back to its sender", async () => {
		// Record anything Alice receives about map positions.
		const aliceUpdates = [];
		alice.client.on("ChatRoomSyncMapData", update => aliceUpdates.push(update));

		// Alice moves; waiting for Bob to hear of it shows that the server broadcast it.
		await move(alice, { Pos: { X: 4, Y: 2 }, PrivateState: {} }, bob);

		// Give any copy sent to Alice the chance to arrive before checking there was none.
		await roundTrip(alice.client);
		expect(aliceUpdates).toEqual([]);
	});

	it.each([
		["null", null],
		["a string", "invalid"],
		["a number", 123]
	])("ignores a position update that is %s", async (_, payload) => {
		// Record anything Bob receives about map positions.
		const bobUpdates = [];
		bob.client.on("ChatRoomSyncMapData", update => bobUpdates.push(update));

		// Alice sends the malformed position.
		alice.client.emit("ChatRoomCharacterMapDataUpdate", payload);

		// Nothing should be broadcast, so allow time for an unexpected message.
		await new Promise(resolve => setTimeout(resolve, 300));
		expect(bobUpdates).toEqual([]);
	});

	it("includes each member's latest position in a new member's room sync", async () => {
		// Alice moves twice, so only her second position should be kept.
		const latestPosition = { Pos: { X: 7, Y: 5 }, PrivateState: { facing: "left" } };
		await move(alice, { Pos: { X: 4, Y: 2 }, PrivateState: {} }, bob);
		await move(alice, latestPosition, bob);

		// Bob moves once.
		const bobPosition = { Pos: { X: 1, Y: 3 }, PrivateState: {} };
		await move(bob, bobPosition, alice);

		// Charlie joins afterwards and receives the current state of the room.
		const charlie = await createUser("Charlie");
		const roomSync = waitFor(charlie.client, "ChatRoomSync");
		expect(await joinRoom(charlie)).toBe("JoinedRoom");
		const characters = (await roomSync).Character;

		// That state includes where Alice and Bob are now.
		const positionOf = user => characters.find(character => character.MemberNumber === user.MemberNumber).MapData;
		expect(positionOf(alice)).toEqual(latestPosition);
		expect(positionOf(bob)).toEqual(bobPosition);
	});
});
