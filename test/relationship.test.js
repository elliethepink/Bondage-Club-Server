import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("relationship messages", () => {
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
		await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Relationship Room",
			Description: "Room for relationship tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		});
		const joined = waitFor(bob, "ChatRoomSearchResponse");
		bob.emit("ChatRoomJoin", { Name: "Relationship Room" });
		await joined;
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("proposes, accepts, and breaks ownership", async () => {
		for (const payload of [null, [], {}, { MemberNumber: "bad" }, { MemberNumber: bobAccount.MemberNumber, Action: [] }]) {
			alice.emit("AccountOwnership", payload);
		}
		for (const payload of [null, [], {}, { MemberNumber: "bad" }, { MemberNumber: bobAccount.MemberNumber, Action: [] }]) {
			alice.emit("AccountLovership", payload);
		}
		const processed = waitFor(alice, "AccountQueryResult");
		alice.emit("AccountQuery", { Query: "EmailStatus" });
		await processed;

		const ownershipCheck = waitFor(alice, "AccountOwnership");
		alice.emit("AccountOwnership", { MemberNumber: bobAccount.MemberNumber });
		expect((await ownershipCheck).Result).toBe("CanOfferStartTrial");

		const ownershipOffer = waitFor(bob, "ChatRoomMessage", message => message.Content === "OfferStartTrial");
		alice.emit("AccountOwnership", { MemberNumber: bobAccount.MemberNumber, Action: "Propose" });
		expect((await ownershipOffer).Type).toBe("ServerMessage");

		const ownershipStart = waitFor(bob, "AccountOwnership", data => data.Ownership);
		bob.emit("AccountOwnership", { MemberNumber: aliceAccount.MemberNumber, Action: "Accept" });
		expect((await ownershipStart).Ownership.Stage).toBe(0);
		expect(await context.emitAndWait(bob, "AccountOwnership", "AccountOwnership", {
			MemberNumber: aliceAccount.MemberNumber,
			Action: "Break"
		})).toEqual({ ClearOwnership: true });
	});

	it("proposes, accepts, and breaks lovership", async () => {
		const lovershipCheck = waitFor(alice, "AccountLovership");
		alice.emit("AccountLovership", { MemberNumber: bobAccount.MemberNumber });
		expect((await lovershipCheck).Result).toBe("CanOfferBeginDating");

		const datingOffer = waitFor(bob, "ChatRoomMessage", message => message.Content === "OfferBeginDating");
		alice.emit("AccountLovership", { MemberNumber: bobAccount.MemberNumber, Action: "Propose" });
		expect((await datingOffer).Type).toBe("ServerMessage");

		const datingCheck = waitFor(bob, "AccountLovership", data => data.Result === "CanBeginDating");
		bob.emit("AccountLovership", { MemberNumber: aliceAccount.MemberNumber });
		expect((await datingCheck).Result).toBe("CanBeginDating");

		const datingStarted = waitFor(bob, "AccountLovership", data => data.Lovership);
		bob.emit("AccountLovership", { MemberNumber: aliceAccount.MemberNumber, Action: "Accept" });
		expect((await datingStarted).Lovership[0].Stage).toBe(0);

		const datingEnded = waitFor(bob, "AccountLovership", data => data.Lovership);
		bob.emit("AccountLovership", { MemberNumber: aliceAccount.MemberNumber, Action: "Break" });
		expect((await datingEnded).Lovership).toEqual([]);
	});

	it("prevents breaking ownership until the seven-day window expires", async () => {
		async function disconnect(client) {
			const disconnected = new Promise(resolve => client.once("disconnect", resolve));
			client.disconnect();
			await disconnected;
		}

		async function logBobBackIn() {
			bob = await context.connectClient();
			const login = await context.emitAndWait(bob, "AccountLogin", "LoginResponse", {
				AccountName: "BOB",
				Password: "PASS123"
			});
			expect(login.MemberNumber).toBe(bobAccount.MemberNumber);
			return login;
		}

		const ownershipWindow = 7 * 24 * 60 * 60 * 1000;
		await context.setAccountOwnership("BOB", {
			MemberNumber: aliceAccount.MemberNumber,
			Name: "Alice",
			Stage: 1,
			Start: Date.now()
		}, "Alice");
		await disconnect(bob);
		const fullOwnership = await logBobBackIn();
		expect(fullOwnership.Ownership.Stage).toBe(1);

		bob.emit("AccountOwnership", { MemberNumber: aliceAccount.MemberNumber, Action: "Break" });
		const processed = waitFor(bob, "AccountQueryResult");
		bob.emit("AccountQuery", { Query: "EmailStatus" });
		await processed;
		await disconnect(bob);
		const stillOwned = await logBobBackIn();
		expect(stillOwned.Ownership.Stage).toBe(1);

		await context.setAccountOwnershipStart("BOB", Date.now() - ownershipWindow - 1);
		await disconnect(bob);
		await logBobBackIn();
		expect(await context.emitAndWait(bob, "AccountOwnership", "AccountOwnership", {
			MemberNumber: aliceAccount.MemberNumber,
			Action: "Break"
		})).toEqual({ ClearOwnership: true });
	});
});
