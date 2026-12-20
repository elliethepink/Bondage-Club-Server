import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room and character messages", () => {
	let context;
	let alice;
	let bob;
	let charlie;
	let aliceAccount;
	let bobAccount;
	let charlieAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		bob = await context.connectClient();
		bobAccount = await context.createAccount(bob, "BOB", "Bob", "bob@example.com");
		charlie = await context.connectClient();
		charlieAccount = await context.createAccount(charlie, "CHARLIE", "Charlie", "charlie@example.com");
		alice.emit("AccountUpdate", {
			ArousalSettings: { OrgasmTimer: 0, OrgasmCount: 0, Progress: 0, ProgressTimer: 0 }
		});
		const roomSync = waitFor(alice, "ChatRoomSync");
		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Room for integration tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");
		expect((await roomSync).Name).toBe("Integration Room");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("creates and join rooms and rejects invalid requests", async () => {
		for (const request of [
			null,
			{},
			{
				Name: "Invalid Room",
				Description: "Too much data",
				Background: "",
				Visibility: ["All"],
				Access: ["All"],
				Private: false,
				Locked: false
			},
			{
				Name: "Invalid Room",
				Description: "Invalid because visibility and private conflict",
				Background: "",
				Visibility: ["All"],
				Private: false,
				Access: ["All"]
			}
		]) {
			expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", request))
				.toBe("InvalidRoomData");
		}

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Duplicate room",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"]
		})).toBe("RoomAlreadyExist");

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Legacy Private",
			Description: "Private legacy client",
			Background: "",
			Language: "EN",
			Private: true,
			Access: ["All"],
			Limit: 10
		})).toBe("ChatRoomCreated");

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Legacy Locked",
			Description: "Locked legacy client",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Locked: true,
			Limit: 10
		})).toBe("ChatRoomCreated");

		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Legacy Locked"
		})).toBe("RoomLocked");

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Banned Room",
			Description: "Bob is banned",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Ban: [bobAccount.MemberNumber],
			Limit: 10
		})).toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Banned Room"
		})).toBe("RoomBanned");

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Full Room",
			Description: "Only one guest slot",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 2
		})).toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Full Room"
		})).toBe("JoinedRoom");
		expect(await context.emitAndWait(charlie, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Full Room"
		})).toBe("RoomFull");

		bob.emit("ChatRoomLeave", "");
		await context.emitAndWait(bob, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		});

		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Public room recreated for joining tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10
		})).toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Integration Room"
		})).toBe("JoinedRoom");
		expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Integration Room"
		})).toBe("AlreadyInRoom");
		bob.emit("ChatRoomLeave", "");
		await context.emitAndWait(bob, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		});

		for (const request of [null, {}, { Name: "" }, { Name: "Room That Does Not Exist" }]) {
			const result = await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", request);
			expect(["InvalidRoomData", "CannotFindRoom"]).toContain(result);
		}
		for (const request of [
			[],
			"Integration Room",
			123,
			{ Name: 123 },
			{ Name: ["Integration Room"] }
		]) {
			expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", request))
				.toBe("InvalidRoomData");
		}
	}, 15_000);

	it("searches and joins a room, then emits character and game updates", async () => {
		const search = await context.emitAndWait(bob, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "",
			Space: [""]
		});
		expect(search.some(room => room.Name === "Integration Room")).toBe(true);

		const joined = waitFor(bob, "ChatRoomSearchResponse");
		const memberJoined = waitFor(alice, "ChatRoomSyncMemberJoin");
		bob.emit("ChatRoomJoin", { Name: "Integration Room" });
		expect(await joined).toBe("JoinedRoom");
		expect((await memberJoined).Character.MemberNumber).toBe(bobAccount.MemberNumber);

		const characterSync = waitFor(bob, "ChatRoomSyncCharacter", data => data.Character.MemberNumber === aliceAccount.MemberNumber);
		alice.emit("AccountUpdate", { Nickname: "Ally", Description: "Updated profile" });
		expect((await characterSync).Character.Nickname).toBe("Ally");

		expect(await context.emitAndWait(alice, "ChatRoomAllowItem", "ChatRoomAllowItem", {
			MemberNumber: bobAccount.MemberNumber
		})).toEqual({ MemberNumber: bobAccount.MemberNumber, AllowItem: true });

		const chatMessage = waitFor(bob, "ChatRoomMessage", message => message.Content === "Hello room");
		alice.emit("ChatRoomChat", { Content: "  Hello room  ", Type: "Chat" });
		expect((await chatMessage).Sender).toBe(aliceAccount.MemberNumber);

		const invalidChatMessages = [];
		const onInvalidChat = message => invalidChatMessages.push(message);
		bob.on("ChatRoomMessage", onInvalidChat);
		for (const payload of [
			null,
			[],
			{},
			{ Content: "Hello", Type: "Unsupported" },
			{ Content: 123, Type: "Chat" },
			{ Content: "A".repeat(2001), Type: "Chat" }
		]) {
			alice.emit("ChatRoomChat", payload);
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		bob.off("ChatRoomMessage", onInvalidChat);
		expect(invalidChatMessages).toEqual([]);

		const gamePacket = waitFor(bob, "ChatRoomGameResponse");
		alice.emit("ChatRoomGame", { Action: "test", Value: 7 });
		expect((await gamePacket).Data).toEqual({ Action: "test", Value: 7 });

		const characterUpdate = waitFor(bob, "ChatRoomSyncSingle");
		alice.emit("ChatRoomCharacterUpdate", {
			ID: bobAccount.OnlineID,
			Appearance: [],
			ActivePose: ["Kneel"]
		});
		expect((await characterUpdate).Character.Appearance).toEqual([]);

		const expression = waitFor(bob, "ChatRoomSyncExpression");
		alice.emit("ChatRoomCharacterExpressionUpdate", { Name: "Happy", Group: "Emotions" });
		expect((await expression).Group).toBe("Emotions");

		const mapData = { Pos: { X: 4, Y: 2 }, PrivateState: {} };
		const mapSync = waitFor(bob, "ChatRoomSyncMapData");
		alice.emit("ChatRoomCharacterMapDataUpdate", mapData);
		expect((await mapSync).MapData).toEqual(mapData);

		const pose = waitFor(bob, "ChatRoomSyncPose");
		alice.emit("ChatRoomCharacterPoseUpdate", { Pose: ["Kneel", 1] });
		expect((await pose).Pose).toEqual(["Kneel"]);

		const emptyPose = waitFor(bob, "ChatRoomSyncPose");
		alice.emit("ChatRoomCharacterPoseUpdate", {});
		expect((await emptyPose).Pose).toEqual([]);

		const arousal = waitFor(bob, "ChatRoomSyncArousal");
		alice.emit("ChatRoomCharacterArousalUpdate", {
			OrgasmTimer: 1,
			OrgasmCount: 2,
			Progress: 3,
			ProgressTimer: 4
		});
		expect((await arousal).Progress).toBe(3);

		const item = waitFor(bob, "ChatRoomSyncItem");
		alice.emit("ChatRoomCharacterItemUpdate", {
			Target: bobAccount.MemberNumber,
			Group: "ItemArms",
			Name: "Cuffs"
		});
		expect((await item).Item.Name).toBe("Cuffs");
	});

	it("leaves a room and removes the member from its active roster", async () => {
		const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
		bob.emit("ChatRoomLeave", "");
		expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
	});
});
