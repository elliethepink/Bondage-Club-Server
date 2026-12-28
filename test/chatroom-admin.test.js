import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room administration messages", () => {
	let context;
	let alice;
	let bob;
	let charlie;
	let aliceAccount;
	let bobAccount;
	let charlieAccount;

	async function createUser(accountName, name, email) {
		const client = await context.connectClient();
		const account = await context.createAccount(client, accountName, name, email);
		client.disconnect();
		return account;
	}

	async function logIn(accountName) {
		const client = await context.connectClient();
		const login = await context.emitAndWait(client, "AccountLogin", "LoginResponse", {
			AccountName: accountName,
			Password: "PASS123"
		});
		expect(login.AccountName).toBe(accountName);
		return client;
	}

	function joinRoom(client) {
		return context.emitAndWait(client, "ChatRoomJoin", "ChatRoomSearchResponse", { Name: "Integration Room" });
	}

	function administerAndSync(action, memberNumber, predicate, listener = alice) {
		const sync = waitFor(listener, "ChatRoomSyncRoomProperties", predicate);
		alice.emit("ChatRoomAdmin", { MemberNumber: memberNumber, Action: action });
		return sync;
	}

	async function administerAndReorder(request) {
		const reorder = waitFor(bob, "ChatRoomSyncReorderPlayers");
		alice.emit("ChatRoomAdmin", request);
		return (await reorder).PlayerOrder;
	}

	// Consumes every ban message, so a late one can't satisfy a subsequent wait.
	async function banBob() {
		const response = waitFor(bob, "ChatRoomSearchResponse");
		const leave = waitFor(alice, "ChatRoomSyncMemberLeave");
		const room = administerAndSync("Ban", bobAccount.MemberNumber, room =>
			room.Ban.includes(bobAccount.MemberNumber));
		return { response: await response, leave: await leave, room: await room };
	}

	beforeAll(async () => {
		context = await startIntegrationServer();
		aliceAccount = await createUser("ALICE", "Alice", "alice@example.com");
		bobAccount = await createUser("BOB", "Bob", "bob@example.com");
		charlieAccount = await createUser("CHARLIE", "Charlie", "charlie@example.com");
	});

	beforeEach(async () => {
		alice = await logIn("ALICE");
		bob = await logIn("BOB");
		charlie = await logIn("CHARLIE");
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
		for (const client of [bob, charlie]) {
			expect(await joinRoom(client)).toBe("JoinedRoom");
		}
	});

	// Rooms are destroyed once empty. Logging in again also evicts any session still being disconnected.
	afterEach(() => {
		for (const client of [alice, bob, charlie]) client?.disconnect();
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("updates room settings", async () => {
		const update = waitFor(alice, "ChatRoomUpdateResponse");
		const properties = waitFor(bob, "ChatRoomSyncRoomProperties", room => room.Name === "Updated Room");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Updated Room",
				Description: "Updated by the room admin",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: [],
				Whitelist: [],
				Limit: 10,
				Language: "EN",
				Visibility: ["All"],
				Access: ["All"],
				BlockCategory: []
			}
		});
		expect(await update).toBe("Updated");
		expect((await properties).Name).toBe("Updated Room");
	});

	it("rejects room updates that use an existing room name", async () => {
		// Create a conflicting room so updating the current room to that name is rejected.
		expect(await context.emitAndWait(charlie, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Duplicate Room",
			Description: "Collision target",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [charlieAccount.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");

		const duplicateName = waitFor(alice, "ChatRoomUpdateResponse");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Duplicate Room",
				Description: "This name is already used",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: [],
				Whitelist: [],
				Limit: 10,
				Language: "EN",
				Visibility: ["All"],
				Access: ["All"],
				BlockCategory: []
			}
		});
		expect(await duplicateName).toBe("RoomAlreadyExist");
	});

	it("rejects room updates with invalid data", async () => {
		// Room updates with invalid data are rejected.
		const invalidUpdate = waitFor(alice, "ChatRoomUpdateResponse");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "",
				Description: "",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: []
			}
		});
		expect(await invalidUpdate).toBe("InvalidRoomData");
	});

	it("ignores room updates from non-admins", async () => {
		// A non-admin cannot update the room, and the attempted room must remain undiscoverable.
		const unauthorizedResponses = [];
		const onUnauthorizedUpdate = response => unauthorizedResponses.push(response);
		charlie.on("ChatRoomUpdateResponse", onUnauthorizedUpdate);
		charlie.emit("ChatRoomAdmin", {
			MemberNumber: charlieAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Unauthorized Room",
				Description: "",
				Background: "",
				Admin: [charlieAccount.MemberNumber],
				Ban: []
			}
		});
		await new Promise(resolve => setTimeout(resolve, 300));
		charlie.off("ChatRoomUpdateResponse", onUnauthorizedUpdate);
		expect(unauthorizedResponses).toEqual([]);

		const search = await context.emitAndWait(charlie, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "Unauthorized",
			Space: [""]
		});
		expect(search.some(room => room.Name === "Unauthorized Room")).toBe(false);
	});

	it("normalizes an out-of-range room limit to the default", async () => {
		const properties = waitFor(alice, "ChatRoomSyncRoomProperties");
		expect(await context.emitAndWait(alice, "ChatRoomAdmin", "ChatRoomUpdateResponse", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Integration Room",
				Description: "Invalid limit should use the default",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: [],
				Limit: 1
			}
		})).toBe("Updated");
		expect((await properties).Limit).toBe(10);
	});

	it("promotes a member to admin", async () => {
		const room = await administerAndSync("Promote", charlieAccount.MemberNumber, room =>
			room.Admin.includes(charlieAccount.MemberNumber), bob);
		expect(room.Admin).toContain(charlieAccount.MemberNumber);
	});

	it("demotes an admin", async () => {
		await administerAndSync("Promote", charlieAccount.MemberNumber, room =>
			room.Admin.includes(charlieAccount.MemberNumber), bob);

		const room = await administerAndSync("Demote", charlieAccount.MemberNumber, room =>
			!room.Admin.includes(charlieAccount.MemberNumber), bob);
		expect(room.Admin).not.toContain(charlieAccount.MemberNumber);
	});

	it("whitelists a member", async () => {
		const room = await administerAndSync("Whitelist", charlieAccount.MemberNumber, room =>
			room.Whitelist.includes(charlieAccount.MemberNumber));
		expect(room.Whitelist).toContain(charlieAccount.MemberNumber);
	});

	it("removes a member from the whitelist", async () => {
		await administerAndSync("Whitelist", charlieAccount.MemberNumber, room =>
			room.Whitelist.includes(charlieAccount.MemberNumber));

		const room = await administerAndSync("Unwhitelist", charlieAccount.MemberNumber, room =>
			!room.Whitelist.includes(charlieAccount.MemberNumber));
		expect(room.Whitelist).not.toContain(charlieAccount.MemberNumber);
	});

	// Players start in join order: Alice, Bob, Charlie.
	it("moves a member right", async () => {
		const order = await administerAndReorder({
			MemberNumber: bobAccount.MemberNumber,
			Action: "MoveRight",
			Publish: false
		});
		expect(order).toEqual([aliceAccount.MemberNumber, charlieAccount.MemberNumber, bobAccount.MemberNumber]);
	});

	it("moves a member left", async () => {
		const order = await administerAndReorder({
			MemberNumber: bobAccount.MemberNumber,
			Action: "MoveLeft",
			Publish: true
		});
		expect(order).toEqual([bobAccount.MemberNumber, aliceAccount.MemberNumber, charlieAccount.MemberNumber]);
	});

	it("swaps two members", async () => {
		const order = await administerAndReorder({
			MemberNumber: aliceAccount.MemberNumber,
			Action: "Swap",
			TargetMemberNumber: aliceAccount.MemberNumber,
			DestinationMemberNumber: charlieAccount.MemberNumber
		});
		expect(order).toEqual([charlieAccount.MemberNumber, bobAccount.MemberNumber, aliceAccount.MemberNumber]);
	});

	it("shuffles members without adding or removing any", async () => {
		const order = await administerAndReorder({
			MemberNumber: bobAccount.MemberNumber,
			Action: "Shuffle"
		});
		expect(order).toHaveLength(3);
		expect(order).toEqual(expect.arrayContaining(
			[aliceAccount.MemberNumber, bobAccount.MemberNumber, charlieAccount.MemberNumber]));
	});

	it("kicks a member, who can then rejoin", async () => {
		const kicked = waitFor(bob, "ChatRoomSearchResponse");
		const kickedLeave = waitFor(alice, "ChatRoomSyncMemberLeave");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Kick"
		});
		expect(await kicked).toBe("RoomKicked");
		expect((await kickedLeave).SourceMemberNumber).toBe(bobAccount.MemberNumber);
		expect(await joinRoom(bob)).toBe("JoinedRoom");
	});

	it("bans a member in the room and blocks them from rejoining", async () => {
		const { response, leave, room } = await banBob();
		expect(response).toBe("RoomBanned");
		expect(leave.SourceMemberNumber).toBe(bobAccount.MemberNumber);
		expect(room.Ban).toContain(bobAccount.MemberNumber);
		expect(await joinRoom(bob)).toBe("RoomBanned");
	});

	it("unbans a member so they can rejoin", async () => {
		await banBob();

		const room = await administerAndSync("Unban", bobAccount.MemberNumber, room =>
			!room.Ban.includes(bobAccount.MemberNumber));
		expect(room.Ban).not.toContain(bobAccount.MemberNumber);
		expect(await joinRoom(bob)).toBe("JoinedRoom");
	});

	it("bans a member who is not in the room", async () => {
		const room = await administerAndSync("Ban", 999999, room => room.Ban.includes(999999));
		expect(room.Ban).toContain(999999);
	});

	it("unbans a member who is not in the room", async () => {
		await administerAndSync("Ban", 999999, room => room.Ban.includes(999999));

		const room = await administerAndSync("Unban", 999999, room => !room.Ban.includes(999999));
		expect(room.Ban).not.toContain(999999);
	});

	it("finds an updated room in search results", async () => {
		expect(await context.emitAndWait(alice, "ChatRoomAdmin", "ChatRoomUpdateResponse", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Updated Room",
				Description: "Updated before searching",
				Background: "",
				Language: "EN",
				Admin: [aliceAccount.MemberNumber],
				Ban: []
			}
		})).toBe("Updated");

		const result = await context.emitAndWait(alice, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "UPDATED ROOM",
			Space: [""]
		});
		expect(result.some(room => room.Name === "Updated Room")).toBe(true);
	});

	it("notifies the room when a member leaves", async () => {
		const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
		bob.emit("ChatRoomLeave", "");
		expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
	});
});
