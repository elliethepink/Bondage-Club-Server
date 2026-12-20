import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("account messages", () => {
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
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("updates account data and email, answers queries, and delivers friend beeps", async () => {
		alice.emit("AccountUpdate", {
			FriendList: [bobAccount.MemberNumber],
			Description: "Alice's profile",
			Nickname: "Ally",
			Name: "ChangedName",
			$blocked: "not persisted"
		});
		bob.emit("AccountUpdate", { FriendList: [aliceAccount.MemberNumber] });

		expect(await context.emitAndWait(alice, "AccountUpdateEmail", "AccountQueryResult", {
			EmailOld: "alice@example.com",
			EmailNew: "alice.updated@example.com"
		})).toEqual({ Query: "EmailUpdate", Result: true });
		expect(await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "EmailStatus"
		})).toEqual({ Query: "EmailStatus", Result: true });

		const friends = await context.emitAndWait(alice, "AccountQuery", "AccountQueryResult", {
			Query: "OnlineFriends"
		});
		expect(friends.Query).toBe("OnlineFriends");
		expect(friends.Result[0].MemberNumber).toBe(bobAccount.MemberNumber);

		const beep = waitFor(bob, "AccountBeep");
		alice.emit("AccountBeep", {
			MemberNumber: bobAccount.MemberNumber,
			Message: "Hello",
			BeepType: "Normal",
			IsSecret: false
		});
		expect((await beep).Message).toBe("Hello");

		const malformedBeeps = [];
		const onMalformedBeep = beep => malformedBeeps.push(beep);
		bob.on("AccountBeep", onMalformedBeep);
		for (const payload of [null, [], {}, { MemberNumber: "bad" }, { MemberNumber: 999999, BeepType: [] }]) {
			alice.emit("AccountBeep", payload);
		}
		await new Promise(resolve => setTimeout(resolve, 300));
		bob.off("AccountBeep", onMalformedBeep);
		expect(malformedBeeps).toEqual([]);
	});

	it("enforces the difficulty change window and allows a later change", async () => {
		async function setDifficulty(client, level) {
			const processed = waitFor(client, "AccountQueryResult");
			client.emit("AccountDifficulty", level);
			client.emit("AccountQuery", { Query: "EmailStatus" });
			await processed;
		}

		async function disconnect(client) {
			const disconnected = new Promise(resolve => client.once("disconnect", resolve));
			client.disconnect();
			await disconnected;
		}

		for (const level of [-1, 4, 1.5, "2", null, [], {}]) {
			await setDifficulty(alice, level);
		}
		await setDifficulty(alice, 1);
		await setDifficulty(alice, 2);
		await disconnect(alice);

		const loginClient = await context.connectClient();
		const unchanged = await context.emitAndWait(loginClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		expect(unchanged.MemberNumber).toBe(aliceAccount.MemberNumber);
		expect(unchanged.Difficulty.Level).toBe(1);

		const windowMs = 7 * 24 * 60 * 60 * 1000;
		await context.setAccountDifficultyLastChange("ALICE", Date.now() - windowMs - 1);
		await disconnect(loginClient);

		const expiredWindowClient = await context.connectClient();
		await context.emitAndWait(expiredWindowClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		await setDifficulty(expiredWindowClient, 2);
		await disconnect(expiredWindowClient);

		const verificationClient = await context.connectClient();
		const changed = await context.emitAndWait(verificationClient, "AccountLogin", "LoginResponse", {
			AccountName: "ALICE",
			Password: "PASS123"
		});
		expect(changed.Difficulty.Level).toBe(2);
	});
});
