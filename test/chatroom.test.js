import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room and character messages", () => {
	let context;
	let alice;
	let bob;
	let charlie;
	let aliceAccount;
	let bobAccount;
	let testNumber = 0;

	// Account changes are persisted, so every test gets its own users.
	async function createUser(name) {
		const client = await context.connectClient();
		const account = await context.createAccount(
			client,
			`${name.toUpperCase()}${testNumber}`,
			name,
			`${name.toLowerCase()}${testNumber}@example.com`
		);
		return [client, account];
	}

	function createRoom(properties) {
		return context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Room for integration tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			...properties
		});
	}

	function joinRoom(client, name = "Integration Room") {
		return context.emitAndWait(client, "ChatRoomJoin", "ChatRoomSearchResponse", { Name: name });
	}

	beforeAll(async () => {
		context = await startIntegrationServer();
	});

	beforeEach(async () => {
		testNumber++;
		[alice, aliceAccount] = await createUser("Alice");
		[bob, bobAccount] = await createUser("Bob");
		[charlie] = await createUser("Charlie");
		expect(await createRoom()).toBe("ChatRoomCreated");
	});

	// Leaving destroys the rooms; the query confirms the server has done so before the next test.
	afterEach(async () => {
		for (const client of [alice, bob, charlie]) {
			client.emit("ChatRoomLeave", "");
			await context.emitAndWait(client, "AccountQuery", "AccountQueryResult", { Query: "EmailStatus" });
			client.disconnect();
		}
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("creates a room and syncs it to the creator", async () => {
		const roomSync = waitFor(alice, "ChatRoomSync", room => room.Name === "New Room");
		expect(await createRoom({ Name: "New Room" })).toBe("ChatRoomCreated");
		expect((await roomSync).Name).toBe("New Room");
	});

	it("rejects invalid room creation requests", async () => {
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
	});

	it("rejects a room name that is already in use", async () => {
		expect(await createRoom()).toBe("RoomAlreadyExist");
	});

	it("hides a room created from a legacy Private request from browsing", async () => {
		expect(await createRoom({ Name: "Legacy Private", Visibility: undefined, Private: true }))
			.toBe("ChatRoomCreated");
		const search = Query => context.emitAndWait(bob, "ChatRoomSearch", "ChatRoomSearchResult", { Query, Space: [""] });

		expect((await search("")).map(room => room.Name)).not.toContain("Legacy Private");
		// Hidden rooms can still be found by exact name, which confirms this one exists.
		expect((await search("LEGACY PRIVATE")).map(room => room.Name)).toContain("Legacy Private");
	});

	it("creates a locked room from a legacy Locked request", async () => {
		expect(await createRoom({ Name: "Legacy Locked", Access: undefined, Locked: true }))
			.toBe("ChatRoomCreated");
		expect(await joinRoom(bob, "Legacy Locked")).toBe("RoomLocked");
	});

	it("refuses to let a banned member join", async () => {
		expect(await createRoom({ Name: "Banned Room", Ban: [bobAccount.MemberNumber] })).toBe("ChatRoomCreated");
		expect(await joinRoom(bob, "Banned Room")).toBe("RoomBanned");
	});

	it("refuses to let a member join a full room", async () => {
		expect(await createRoom({ Name: "Full Room", Limit: 2 })).toBe("ChatRoomCreated");
		expect(await joinRoom(bob, "Full Room")).toBe("JoinedRoom");
		expect(await joinRoom(charlie, "Full Room")).toBe("RoomFull");
	});

	it("rejects joining a room the member is already in", async () => {
		expect(await joinRoom(bob)).toBe("JoinedRoom");
		expect(await joinRoom(bob)).toBe("AlreadyInRoom");
	});

	it("reports that a nonexistent room cannot be found", async () => {
		expect(await joinRoom(bob, "Room That Does Not Exist")).toBe("CannotFindRoom");
	});

	it("rejects malformed join requests", async () => {
		for (const request of [
			null,
			{},
			{ Name: "" },
			[],
			"Integration Room",
			123,
			{ Name: 123 },
			{ Name: ["Integration Room"] }
		]) {
			expect(await context.emitAndWait(bob, "ChatRoomJoin", "ChatRoomSearchResponse", request))
				.toBe("InvalidRoomData");
		}
	});

	it("lists an open room in search results", async () => {
		const search = await context.emitAndWait(bob, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "",
			Space: [""]
		});
		expect(search.some(room => room.Name === "Integration Room")).toBe(true);
	});

	it("joins a room and notifies its members", async () => {
		const memberJoined = waitFor(alice, "ChatRoomSyncMemberJoin");
		expect(await joinRoom(bob)).toBe("JoinedRoom");
		expect((await memberJoined).Character.MemberNumber).toBe(bobAccount.MemberNumber);
	});

	describe("with a second member in the room", () => {
		beforeEach(async () => {
			const entered = waitFor(bob, "ChatRoomMessage", message => message.Content === "ServerEnter");
			expect(await joinRoom(bob)).toBe("JoinedRoom");
			await entered;
		});

		it("syncs a character profile update", async () => {
			const characterSync = waitFor(bob, "ChatRoomSyncCharacter", data => data.Character.MemberNumber === aliceAccount.MemberNumber);
			alice.emit("AccountUpdate", { Nickname: "Ally", Description: "Updated profile" });
			expect((await characterSync).Character.Nickname).toBe("Ally");
		});

		it("reports whether items are allowed on a member", async () => {
			expect(await context.emitAndWait(alice, "ChatRoomAllowItem", "ChatRoomAllowItem", {
				MemberNumber: bobAccount.MemberNumber
			})).toEqual({ MemberNumber: bobAccount.MemberNumber, AllowItem: true });
		});

		it("broadcasts chat messages", async () => {
			const chatMessage = waitFor(bob, "ChatRoomMessage", message => message.Content === "Hello room");
			alice.emit("ChatRoomChat", { Content: "  Hello room  ", Type: "Chat" });
			expect((await chatMessage).Sender).toBe(aliceAccount.MemberNumber);
		});

		it("ignores invalid chat messages", async () => {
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
		});

		it("relays game packets", async () => {
			const gamePacket = waitFor(bob, "ChatRoomGameResponse");
			alice.emit("ChatRoomGame", { Action: "test", Value: 7 });
			expect((await gamePacket).Data).toEqual({ Action: "test", Value: 7 });
		});

		it("syncs an appearance update to a member", async () => {
			const characterUpdate = waitFor(bob, "ChatRoomSyncSingle");
			alice.emit("ChatRoomCharacterUpdate", {
				ID: bobAccount.OnlineID,
				Appearance: [],
				ActivePose: ["Kneel"]
			});
			expect((await characterUpdate).Character.Appearance).toEqual([]);
		});

		it("syncs an expression change", async () => {
			const expression = waitFor(bob, "ChatRoomSyncExpression");
			alice.emit("ChatRoomCharacterExpressionUpdate", { Name: "Happy", Group: "Emotions" });
			expect((await expression).Group).toBe("Emotions");
		});

		it("syncs map position data", async () => {
			const mapData = { Pos: { X: 4, Y: 2 }, PrivateState: {} };
			const mapSync = waitFor(bob, "ChatRoomSyncMapData");
			alice.emit("ChatRoomCharacterMapDataUpdate", mapData);
			expect((await mapSync).MapData).toEqual(mapData);
		});

		it("syncs a pose change", async () => {
			const pose = waitFor(bob, "ChatRoomSyncPose");
			alice.emit("ChatRoomCharacterPoseUpdate", { Pose: ["Kneel", 1] });
			expect((await pose).Pose).toEqual(["Kneel"]);
		});

		it("clears the pose when none is given", async () => {
			const pose = waitFor(bob, "ChatRoomSyncPose", data => data.Pose.includes("Kneel"));
			alice.emit("ChatRoomCharacterPoseUpdate", { Pose: ["Kneel"] });
			await pose;

			const emptyPose = waitFor(bob, "ChatRoomSyncPose");
			alice.emit("ChatRoomCharacterPoseUpdate", {});
			expect((await emptyPose).Pose).toEqual([]);
		});

		it("syncs an arousal change", async () => {
			// Arousal updates are ignored unless the account has arousal settings.
			alice.emit("AccountUpdate", {
				ArousalSettings: { OrgasmTimer: 0, OrgasmCount: 0, Progress: 0, ProgressTimer: 0 }
			});
			const arousal = waitFor(bob, "ChatRoomSyncArousal");
			alice.emit("ChatRoomCharacterArousalUpdate", {
				OrgasmTimer: 1,
				OrgasmCount: 2,
				Progress: 3,
				ProgressTimer: 4
			});
			expect((await arousal).Progress).toBe(3);
		});

		it("syncs an item applied to a member", async () => {
			const item = waitFor(bob, "ChatRoomSyncItem");
			alice.emit("ChatRoomCharacterItemUpdate", {
				Target: bobAccount.MemberNumber,
				Group: "ItemArms",
				Name: "Cuffs"
			});
			expect((await item).Item.Name).toBe("Cuffs");
		});

		it("notifies the room when a member leaves", async () => {
			const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
			bob.emit("ChatRoomLeave", "");
			expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
		});
	});
});
