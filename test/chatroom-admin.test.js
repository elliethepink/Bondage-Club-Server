import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room administration messages", () => {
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
		await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Room for integration tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		});
		const joined = waitFor(bob, "ChatRoomSearchResponse");
		bob.emit("ChatRoomJoin", { Name: "Integration Room" });
		await joined;
		const charlieJoined = waitFor(charlie, "ChatRoomSearchResponse");
		charlie.emit("ChatRoomJoin", { Name: "Integration Room" });
		await charlieJoined;
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("updates room settings and promotes a member", async () => {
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

		const promoteSync = waitFor(bob, "ChatRoomSyncRoomProperties", room => room.Admin.includes(bobAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", { MemberNumber: bobAccount.MemberNumber, Action: "Promote" });
		expect((await promoteSync).Admin).toContain(bobAccount.MemberNumber);
	});

	it("handles room administration edge cases", async () => {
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

		const charlieRejoined = waitFor(charlie, "ChatRoomSearchResponse");
		charlie.emit("ChatRoomJoin", { Name: "Updated Room" });
		expect(await charlieRejoined).toBe("JoinedRoom");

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

		const limitUpdate = waitFor(alice, "ChatRoomUpdateResponse");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Updated Room",
				Description: "Invalid limit should use the default",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: [],
				Whitelist: [],
				Limit: 1,
				Language: "EN",
				Visibility: ["All"],
				Access: ["All"],
				BlockCategory: []
			}
		});
		expect(await limitUpdate).toBe("Updated");

		const promoted = waitFor(bob, "ChatRoomSyncRoomProperties", room =>
			room.Admin.includes(charlieAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: charlieAccount.MemberNumber,
			Action: "Promote"
		});
		expect((await promoted).Admin).toContain(charlieAccount.MemberNumber);

		const demoted = waitFor(bob, "ChatRoomSyncRoomProperties", room =>
			!room.Admin.includes(charlieAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: charlieAccount.MemberNumber,
			Action: "Demote"
		});
		expect((await demoted).Admin).not.toContain(charlieAccount.MemberNumber);

		const whitelisted = waitFor(alice, "ChatRoomSyncRoomProperties", room =>
			room.Whitelist.includes(charlieAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: charlieAccount.MemberNumber,
			Action: "Whitelist"
		});
		expect((await whitelisted).Whitelist).toContain(charlieAccount.MemberNumber);

		const unwhitelisted = waitFor(alice, "ChatRoomSyncRoomProperties", room =>
			!room.Whitelist.includes(charlieAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: charlieAccount.MemberNumber,
			Action: "Unwhitelist"
		});
		expect((await unwhitelisted).Whitelist).not.toContain(charlieAccount.MemberNumber);

		const movedRight = waitFor(bob, "ChatRoomSyncReorderPlayers");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "MoveRight",
			Publish: false
		});
		await movedRight;

		const movedLeft = waitFor(alice, "ChatRoomSyncReorderPlayers");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "MoveLeft",
			Publish: true
		});
		await movedLeft;

		const swapped = waitFor(alice, "ChatRoomSyncReorderPlayers");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: aliceAccount.MemberNumber,
			Action: "Swap",
			TargetMemberNumber: bobAccount.MemberNumber,
			DestinationMemberNumber: charlieAccount.MemberNumber
		});
		await swapped;

		const shuffled = waitFor(alice, "ChatRoomSyncReorderPlayers");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Shuffle"
		});
		await shuffled;

		const kicked = waitFor(bob, "ChatRoomSearchResponse");
		const kickedLeave = waitFor(alice, "ChatRoomSyncMemberLeave");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Kick"
		});
		expect(await kicked).toBe("RoomKicked");
		expect((await kickedLeave).SourceMemberNumber).toBe(bobAccount.MemberNumber);

		const bobRejoined = waitFor(bob, "ChatRoomSearchResponse");
		bob.emit("ChatRoomJoin", { Name: "Updated Room" });
		expect(await bobRejoined).toBe("JoinedRoom");

		const banned = waitFor(bob, "ChatRoomSearchResponse");
		const bannedLeave = waitFor(alice, "ChatRoomSyncMemberLeave");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Ban"
		});
		expect(await banned).toBe("RoomBanned");
		expect((await bannedLeave).SourceMemberNumber).toBe(bobAccount.MemberNumber);

		const unbanned = waitFor(alice, "ChatRoomSyncRoomProperties", room =>
			!room.Ban.includes(bobAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Unban"
		});
		expect((await unbanned).Ban).not.toContain(bobAccount.MemberNumber);

		const bobRejoinedAgain = waitFor(bob, "ChatRoomSearchResponse");
		bob.emit("ChatRoomJoin", { Name: "Updated Room" });
		expect(await bobRejoinedAgain).toBe("JoinedRoom");

		const outOfRoomBan = waitFor(alice, "ChatRoomSyncRoomProperties", room =>
			room.Ban.includes(999999));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: 999999,
			Action: "Ban"
		});
		expect((await outOfRoomBan).Ban).toContain(999999);

		const outOfRoomUnban = waitFor(alice, "ChatRoomSyncRoomProperties", room =>
			!room.Ban.includes(999999));
		alice.emit("ChatRoomAdmin", {
			MemberNumber: 999999,
			Action: "Unban"
		});
		expect((await outOfRoomUnban).Ban).not.toContain(999999);
	}, 15_000);

	it("searches for the updated room and leaves it", async () => {
		const result = await context.emitAndWait(alice, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "UPDATED ROOM",
			Space: [""]
		});
		expect(result.some(room => room.Name === "Updated Room")).toBe(true);

		const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
		bob.emit("ChatRoomLeave", "");
		expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
	});
});
