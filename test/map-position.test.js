import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("character map positions", () => {
	let context;
	let alice;
	let bob;
	let aliceAccount;
	let bobAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		bob = await context.connectClient();
		bobAccount = await context.createAccount(bob, "BOB", "Bob", "bob@example.com");

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Map Room",
			Description: "Room for map position tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Map Room"
		})).toBe("JoinedRoom");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("broadcasts each character's latest position and includes it in a new member's room sync", async () => {
		const aliceUpdates = [];
		alice.on("ChatRoomSyncMapData", update => aliceUpdates.push(update));

		const firstPosition = { Pos: { X: 4, Y: 2 }, PrivateState: {} };
		const firstSync = waitFor(bob, "ChatRoomSyncMapData");
		alice.emit("ChatRoomCharacterMapDataUpdate", firstPosition);
		expect(await firstSync).toEqual({ MemberNumber: aliceAccount.MemberNumber, MapData: firstPosition });

		const latestPosition = { Pos: { X: 7, Y: 5 }, PrivateState: { facing: "left" } };
		const latestSync = waitFor(bob, "ChatRoomSyncMapData");
		alice.emit("ChatRoomCharacterMapDataUpdate", latestPosition);
		expect(await latestSync).toEqual({ MemberNumber: aliceAccount.MemberNumber, MapData: latestPosition });

		const malformedMapUpdates = [];
		const onMalformedMapUpdate = update => malformedMapUpdates.push(update);
		bob.on("ChatRoomSyncMapData", onMalformedMapUpdate);
		for (const payload of [null, "invalid", 123]) {
			alice.emit("ChatRoomCharacterMapDataUpdate", payload);
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		bob.off("ChatRoomSyncMapData", onMalformedMapUpdate);
		expect(malformedMapUpdates).toEqual([]);

		const processed = waitFor(alice, "AccountQueryResult");
		alice.emit("AccountQuery", { Query: "EmailStatus" });
		await processed;
		expect(aliceUpdates).toEqual([]);

		const bobPosition = { Pos: { X: 1, Y: 3 }, PrivateState: {} };
		const bobSync = waitFor(alice, "ChatRoomSyncMapData");
		bob.emit("ChatRoomCharacterMapDataUpdate", bobPosition);
		expect(await bobSync).toEqual({ MemberNumber: bobAccount.MemberNumber, MapData: bobPosition });

		const charlie = await context.connectClient();
		await context.createAccount(charlie, "CHARLIE", "Charlie", "charlie@example.com");
		const roomSync = waitFor(charlie, "ChatRoomSync");
		expect(await context.emitAndWait(charlie, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Map Room"
		})).toBe("JoinedRoom");
		const characters = (await roomSync).Character;
		expect(characters.find(character => character.MemberNumber === aliceAccount.MemberNumber).MapData).toEqual(latestPosition);
		expect(characters.find(character => character.MemberNumber === bobAccount.MemberNumber).MapData).toEqual(bobPosition);
	});
});
